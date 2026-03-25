const express = require('express');
const cors = require('cors');
const multer = require('multer');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const aiIntegration = require('./ai-integration.js');

const http = require('http');
const { Server } = require('socket.io');

const app = express();
const PORT = 5000;

// Create HTTP server and Socket.IO
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*' }
});

// Handle socket connections
io.on('connection', (socket) => {
    console.log('Worker client connected via WebSocket:', socket.id);
    socket.on('disconnect', () => console.log('Worker client disconnected:', socket.id));
});

// Middleware
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Ensure uploads directory exists
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}

// Multer Setup for File Uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads/');
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + '-' + file.originalname);
    }
});
const upload = multer({ storage: storage });

// Database Setup
const db = new sqlite3.Database('./health_data.db', (err) => {
    if (err) {
        console.error('Error opening database ' + err.message);
    } else {
        console.log('Connected to the SQLite database.');
        db.run(`CREATE TABLE IF NOT EXISTS reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            userId TEXT,
            userName TEXT,
            address TEXT,
            symptoms TEXT,
            otherSymptom TEXT,
            startDate TEXT,
            temperature TEXT,
            temperatureUnit TEXT,
            contactWithInfected TEXT,
            files TEXT,
            status TEXT DEFAULT 'Pending' COLLATE NOCASE, 
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) {
                console.error("Table creation error: " + err.message);
            } else {
                // Migration: Add address column if it doesn't exist
                db.run(`ALTER TABLE reports ADD COLUMN address TEXT`, (err) => {
                    if (err && !err.message.includes("duplicate column name")) {
                        console.error("Migration error (adding address): " + err.message);
                    } else if (!err) {
                        console.log("Migration success: Added 'address' column.");
                    }
                });
            }
        });

        // Workers Table
        db.run(`CREATE TABLE IF NOT EXISTS workers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            email TEXT,
            phone TEXT,
            assignedArea TEXT,
            joinedDate DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        // Official Reports Table
        db.run(`CREATE TABLE IF NOT EXISTS official_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            workerId TEXT,
            workerName TEXT,
            title TEXT,
            description TEXT,
            priority TEXT,
            files TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        // Alerts Table
        db.run(`CREATE TABLE IF NOT EXISTS alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            message TEXT,
            target TEXT, 
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )`); // target: 'all', 'worker', 'public'

        // Migration: Add address column if it doesn't exist (Already present)
        // Migration: Add source column
        db.run(`ALTER TABLE reports ADD COLUMN source TEXT DEFAULT 'public'`, (err) => {
            if (err && !err.message.includes("duplicate column name")) {
                console.error("Migration error (adding source): " + err.message);
            } else if (!err) {
                console.log("Migration success: Added 'source' column.");
            }
        });

        // Migration: AI columns
        const aiColumns = [
            'ALTER TABLE reports ADD COLUMN ai_disease TEXT',
            'ALTER TABLE reports ADD COLUMN ai_confidence REAL',
            'ALTER TABLE reports ADD COLUMN ai_waterborne INTEGER DEFAULT 0',
            'ALTER TABLE reports ADD COLUMN ai_recommendation TEXT'
        ];

        aiColumns.forEach(sql => {
            db.run(sql, (err) => {
                if (err && !err.message.includes("duplicate column name")) {
                    console.error("Migration error (AI columns): " + err.message);
                }
            });
        });

    }
});

// Routes

// Authentication Route
app.post('/api/login', (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required' });
    }

    if (password !== '1234') {
        return res.status(401).json({ error: 'Invalid password' });
    }

    let role = null;
    const lowerUsername = username.toLowerCase();
    
    if (lowerUsername === 'abishek') {
        role = 'public';
    } else if (lowerUsername === 'akeel') {
        role = 'Worker';
    } else if (lowerUsername === 'aishu') {
        role = 'Official';
    } else {
        return res.status(403).json({ error: 'Access denied: No permission to enter' });
    }

    return res.json({ success: true, username, role, message: 'Login successful' });
});

// ... (existing routes)

// 7. Official Reports Routes
app.post('/api/official-reports', upload.array('files'), (req, res) => {
    const { workerId, workerName, title, description, priority } = req.body;
    const files = req.files ? JSON.stringify(req.files.map(f => f.filename)) : '[]';

    const sql = `INSERT INTO official_reports (workerId, workerName, title, description, priority, files) 
                 VALUES (?, ?, ?, ?, ?, ?)`;

    db.run(sql, [workerId, workerName, title, description, priority, files], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        
        const reportId = this.lastID;
        const newReport = { id: reportId, workerId, workerName, title, description, priority, timestamp: new Date().toISOString() };
        
        // Emit to official dashboards
        io.emit('new_official_report', newReport);
        
        res.json({ message: 'Official report submitted successfully', id: reportId });
    });
});

app.get('/api/official-reports', (req, res) => {
    db.all(`SELECT * FROM official_reports ORDER BY timestamp DESC`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.put('/api/official-reports/:id/verify', (req, res) => {
    // Migration: ensure verified column exists
    db.run(`ALTER TABLE official_reports ADD COLUMN verified INTEGER DEFAULT 0`, (err) => {
        // Ignore duplicate column error if already exists
        db.run(`UPDATE official_reports SET verified = 1 WHERE id = ?`, [req.params.id], function(err) {
             if (err) return res.status(500).json({ error: err.message });
             
             // Optionally notify the worker if we had their socket or broadcast
             io.emit('official_report_verified', { id: req.params.id });
             
             res.json({ message: 'Verified successfully' });
        });
    });
});



// 1. Submit Report (save, call AI, store AI results, log to terminal)
const AI_API_URL = process.env.AI_API_URL || 'http://localhost:5001';

app.post('/api/submit-report', upload.array('files'), (req, res) => {
    console.log("Received report submission:", req.body); // Debug log
    const { userId, userName, address, symptoms, otherSymptom, startDate, temperature, temperatureUnit, contactWithInfected, source } = req.body;
    const files = req.files ? JSON.stringify(req.files.map(f => f.filename)) : '[]';
    const reportSource = source || 'public'; // Default to public

    const sql = `INSERT INTO reports (userId, userName, address, symptoms, otherSymptom, startDate, temperature, temperatureUnit, contactWithInfected, files, status, source) 
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)`;

    db.run(sql, [userId, userName, address, symptoms, otherSymptom, startDate, temperature, temperatureUnit, contactWithInfected, files, reportSource], async function (err) {
        if (err) {
            return res.status(500).json({ error: err.message });
        }

        const reportId = this.lastID;

        // Call AI service to get prediction
        try {
            const aiResponse = await axios.post(`${AI_API_URL}/api/predict`, {
                symptoms: symptoms,
                filter_waterborne: true
            }, { timeout: 30000 });

            const aiData = aiResponse.data || {};
            const pred = aiData.prediction || {};
            const aiDisease = pred.disease || null;
            const aiConfidence = pred.confidence || null;
            const aiWaterborne = pred.waterborne ? 1 : 0;
            const aiRecommendation = aiData.recommendation || null;

            // Save AI results to DB
            const updateSql = `UPDATE reports SET ai_disease = ?, ai_confidence = ?, ai_waterborne = ?, ai_recommendation = ? WHERE id = ?`;
            db.run(updateSql, [aiDisease, aiConfidence, aiWaterborne, aiRecommendation, reportId], function (uerr) {
                if (uerr) console.error('Failed to save AI results for report', reportId, uerr.message);
                else {
                    console.log(`AI prediction saved for report ${reportId}: ${aiDisease} (${aiConfidence})`);
                    // Emit websocket event to worker dashboards
                    try {
                        io.emit('ai_prediction', {
                            reportId: reportId,
                            disease: aiDisease,
                            confidence: aiConfidence,
                            waterborne: !!aiWaterborne,
                            recommendation: aiRecommendation,
                            symptoms: symptoms,
                            userName: userName,
                            address: address
                        });
                    } catch (emitErr) {
                        console.error('Failed to emit AI prediction via WebSocket', emitErr.message || emitErr);
                    }
                }
            });

            // Log to terminal for operator visibility
            console.log(`AI Result [Report ${reportId}]: ${aiDisease} — confidence: ${aiConfidence} — waterborne: ${aiWaterborne}`);

            // Respond with report id and AI prediction
            return res.json({ message: 'Report submitted successfully', id: reportId, ai_prediction: aiData });

        } catch (aiErr) {
            console.error('AI service error:', aiErr.message || aiErr);
            // Respond without AI prediction if AI call failed
            return res.json({ message: 'Report submitted successfully', id: reportId, ai_prediction: null });
        }
    });
});

// 2. Get Reports (Filter by status optional)
app.get('/api/reports', (req, res) => {
    const { status, source, userId } = req.query;
    let sql = `SELECT * FROM reports`;
    let params = [];
    let conditions = [];

    if (status) {
        if (status.includes(',')) {
            const statuses = status.split(',');
            const placeholders = statuses.map(() => '?').join(',');
            conditions.push(`status IN (${placeholders})`);
            params.push(...statuses);
        } else {
            conditions.push(`status = ?`);
            params.push(status);
        }
    }

    if (source) {
        conditions.push(`source = ?`);
        params.push(source);
    }

    if (userId) {
        conditions.push(`userId = ?`);
        params.push(userId);
    }

    if (conditions.length > 0) {
        sql += ` WHERE ` + conditions.join(' AND ');
    }

    sql += ` ORDER BY timestamp DESC`;

    db.all(sql, params, (err, rows) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        res.json(rows);
    });
});

// 3. Update Report Status (Verify/Reject)
app.put('/api/reports/:id/status', (req, res) => {
    const { status } = req.body;
    const { id } = req.params;

    if (!['Pending', 'Verified', 'Rejected'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
    }

    const sql = `UPDATE reports SET status = ? WHERE id = ?`;
    db.run(sql, [status, id], function (err) {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        res.json({ message: 'Status updated successfully', changes: this.changes });
    });
});

// 4. Delete Report
app.delete('/api/reports/:id', (req, res) => {
    const { id } = req.params;

    // First, get the file path to delete it
    db.get(`SELECT files FROM reports WHERE id = ?`, [id], (err, row) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        if (!row) {
            return res.status(404).json({ error: 'Report not found' });
        }

        // Delete files
        try {
            const files = JSON.parse(row.files || '[]');
            files.forEach(file => {
                const filePath = path.join(__dirname, 'uploads', file);
                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                }
            });
            // Migration: Add AI prediction columns if they don't exist
            db.run(`ALTER TABLE reports ADD COLUMN ai_disease TEXT`, (err) => {
                if (err && !err.message.includes("duplicate column name")) {
                    console.error("Migration error (adding ai_disease): " + err.message);
                }
            });
            db.run(`ALTER TABLE reports ADD COLUMN ai_confidence REAL`, (err) => {
                if (err && !err.message.includes("duplicate column name")) {
                    console.error("Migration error (adding ai_confidence): " + err.message);
                }
            });
            db.run(`ALTER TABLE reports ADD COLUMN ai_waterborne INTEGER DEFAULT 0`, (err) => {
                if (err && !err.message.includes("duplicate column name")) {
                    console.error("Migration error (adding ai_waterborne): " + err.message);
                }
            });
            db.run(`ALTER TABLE reports ADD COLUMN ai_recommendation TEXT`, (err) => {
                if (err && !err.message.includes("duplicate column name")) {
                    console.error("Migration error (adding ai_recommendation): " + err.message);
                }
            });
        } catch (e) {
            console.error('Error deleting files:', e);
        }

        // Delete from DB
        const sql = `DELETE FROM reports WHERE id = ?`;
        db.run(sql, id, function (err) {
            if (err) {
                return res.status(500).json({ error: err.message });
            }
            res.json({ message: 'Report deleted successfully', changes: this.changes });
        });
    });
});

// 5. Worker Management Routes
app.get('/api/workers', (req, res) => {
    db.all(`SELECT * FROM workers ORDER BY joinedDate DESC`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/workers', (req, res) => {
    const { name, email, phone, assignedArea } = req.body;
    const sql = `INSERT INTO workers (name, email, phone, assignedArea) VALUES (?, ?, ?, ?)`;
    db.run(sql, [name, email, phone, assignedArea], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ id: this.lastID, message: 'Worker added successfully' });
    });
});

app.delete('/api/workers/:id', (req, res) => {
    const { id } = req.params;
    db.run(`DELETE FROM workers WHERE id = ?`, id, function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Worker removed successfully' });
    });
});

// 6. Alert Routes
app.post('/api/alerts', (req, res) => {
    const { message, target } = req.body;
    console.log(`Alert Received: [Target: ${target}] ${message}`);
    const sql = `INSERT INTO alerts (message, target) VALUES (?, ?)`;
    db.run(sql, [message, target], function (err) {
        if (err) {
            console.error('Database error in alerts:', err.message);
            return res.status(500).json({ error: err.message });
        }
        const alertId = this.lastID;
        const newAlertRecord = { id: alertId, message, target, timestamp: new Date().toISOString() };
        
        // Emit to real-time clients
        io.emit('new_alert', newAlertRecord);
        
        res.json({ id: alertId, message: 'Alert sent successfully' });
    });
});

app.get('/api/alerts', (req, res) => {
    const target = req.query.target ? req.query.target.trim() : null;
    let sql = `SELECT * FROM alerts`;
    let params = [];
    
    if (target && target !== 'all') {
        sql += ` WHERE target = ? OR target = 'all'`;
        params.push(target);
    }
    
    sql += ` ORDER BY timestamp DESC`;

    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// ==================== AI DISEASE PREDICTION ROUTES ====================

// 1. Predict disease from symptoms
app.post('/api/ai/predict', aiIntegration.predictDisease);

// 2. Submit report with AI disease prediction
app.post('/api/reports-with-ai', upload.array('files'), aiIntegration.submitReportWithAI);

// 3. Get prediction for existing report
app.post('/api/reports/:id/predict', aiIntegration.getPredictionForReport);

// 4. Batch predict multiple reports
app.post('/api/reports/batch-predict', aiIntegration.batchPredict);

// 5. Get waterborne disease summary
app.get('/api/reports/ai/waterborne-summary', aiIntegration.getWaterborneSummary);

// 6. Get all available diseases
app.get('/api/ai/diseases', aiIntegration.getDiseases);

// Start Server
server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
