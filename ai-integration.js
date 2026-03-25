/*
 * Disease Prediction Integration for Express Backend
 * Add these endpoints to your server.js to integrate with the Python AI model
 */

const axios = require('axios');

// Configuration
const AI_API_URL = 'http://localhost:5001';
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// Database Setup
const dbPath = path.resolve(__dirname, 'health_data.db');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Error opening database in ai-integration: ' + err.message);
    } else {
        console.log('Connected to the SQLite database (ai-integration).');
    }
});

/**
 * Predict disease from symptoms
 * POST /api/ai/predict
 */
const predictDisease = async (req, res) => {
    try {
        const { symptoms, filter_waterborne } = req.body;

        if (!symptoms || typeof symptoms !== 'string') {
            return res.status(400).json({ error: 'Symptoms must be a non-empty string' });
        }

        // Call Python AI API
        const response = await axios.post(`${AI_API_URL}/api/predict`, {
            symptoms: symptoms,
            filter_waterborne: filter_waterborne !== false // Default to true
        });

        res.json(response.data);
    } catch (error) {
        console.error('Error calling AI API:', error.message);

        if (error.response) {
            return res.status(error.response.status).json(error.response.data);
        }

        res.status(503).json({
            error: 'AI Service unavailable. Make sure Python Flask server is running on port 5001',
            details: error.message
        });
    }
};

/**
 * Submit report with disease prediction
 * POST /api/reports-with-ai
 * Combines report submission with AI disease prediction
 */
const submitReportWithAI = async (req, res) => {
    try {
        const { userId, userName, address, symptoms, otherSymptom, startDate, temperature, temperatureUnit, contactWithInfected, source } = req.body;

        if (!symptoms) {
            return res.status(400).json({ error: 'Symptoms are required' });
        }

        // Get disease prediction from AI model
        let aiPrediction = null;
        try {
            const aiResponse = await axios.post(`${AI_API_URL}/api/predict`, {
                symptoms: symptoms,
                filter_waterborne: true
            });
            aiPrediction = aiResponse.data;
        } catch (aiError) {
            console.warn('AI prediction failed:', aiError.message);
            // Continue without AI prediction
        }

        // Save report to database
        const files = req.files ? JSON.stringify(req.files.map(f => f.filename)) : '[]';
        const reportSource = source || 'public';

        const sql = `INSERT INTO reports (userId, userName, address, symptoms, otherSymptom, startDate, temperature, temperatureUnit, contactWithInfected, files, status, source) 
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)`;

        db.run(sql, [userId, userName, address, symptoms, otherSymptom, startDate, temperature, temperatureUnit, contactWithInfected, files, reportSource], function (err) {
            if (err) {
                return res.status(500).json({ error: err.message });
            }

            const reportId = this.lastID;

            res.json({
                message: 'Report submitted successfully',
                id: reportId,
                ai_prediction: aiPrediction || { note: 'AI prediction unavailable' }
            });
        });
    } catch (error) {
        console.error('Error submitting report with AI:', error.message);
        res.status(500).json({ error: error.message });
    }
};

/**
 * Get disease prediction for existing report
 * POST /api/reports/:id/predict
 */
const getPredictionForReport = async (req, res) => {
    try {
        const { id } = req.params;

        // Get report from database
        db.get('SELECT symptoms FROM reports WHERE id = ?', [id], async (err, row) => {
            if (err) {
                return res.status(500).json({ error: err.message });
            }

            if (!row) {
                return res.status(404).json({ error: 'Report not found' });
            }

            try {
                // Get prediction from AI model
                const aiResponse = await axios.post(`${AI_API_URL}/api/predict`, {
                    symptoms: row.symptoms,
                    filter_waterborne: true
                });

                res.json({
                    reportId: id,
                    symptoms: row.symptoms,
                    prediction: aiResponse.data.prediction,
                    top_3_predictions: aiResponse.data.top_3_predictions,
                    waterborne_predictions: aiResponse.data.waterborne_predictions,
                    recommendation: aiResponse.data.recommendation
                });
            } catch (aiError) {
                res.status(503).json({
                    error: 'AI Service unavailable',
                    details: 'Make sure Python Flask server is running on port 5001'
                });
            }
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

/**
 * Batch predict multiple reports
 * POST /api/reports/batch-predict
 */
const batchPredict = async (req, res) => {
    try {
        const { report_ids } = req.body;

        if (!report_ids || !Array.isArray(report_ids)) {
            return res.status(400).json({ error: 'report_ids array is required' });
        }

        // Get all reports
        const placeholders = report_ids.map(() => '?').join(',');
        db.all(`SELECT id, symptoms FROM reports WHERE id IN (${placeholders})`, report_ids, async (err, rows) => {
            if (err) {
                return res.status(500).json({ error: err.message });
            }

            const symptomList = rows.map(row => ({
                id: row.id,
                symptoms: row.symptoms
            }));

            try {
                // Call batch predict endpoint
                const aiResponse = await axios.post(`${AI_API_URL}/api/batch-predict`, {
                    symptom_list: symptomList
                });

                res.json(aiResponse.data);
            } catch (aiError) {
                res.status(503).json({
                    error: 'AI Service unavailable',
                    details: 'Make sure Python Flask server is running on port 5001'
                });
            }
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

/**
 * Get summary of waterborne diseases in reports
 * GET /api/reports/ai/waterborne-summary
 */
const getWaterborneSummary = async (req, res) => {
    try {
        // Get all reports with pending or verified status
        db.all('SELECT id, symptoms, status FROM reports WHERE status IN (?, ?)', ['Pending', 'Verified'], async (err, rows) => {
            if (err) {
                return res.status(500).json({ error: err.message });
            }

            const summaryData = {
                total_reports: rows.length,
                waterborne_suspected: 0,
                waterborne_reports: [],
                summary_by_disease: {}
            };

            let processed = 0;

            // Process each report
            for (const report of rows) {
                try {
                    const aiResponse = await axios.post(`${AI_API_URL}/api/predict`, {
                        symptoms: report.symptoms,
                        filter_waterborne: true
                    });

                    if (aiResponse.data.waterborne_alert) {
                        summaryData.waterborne_suspected++;
                        summaryData.waterborne_reports.push({
                            reportId: report.id,
                            disease: aiResponse.data.prediction.disease,
                            confidence: aiResponse.data.prediction.confidence_percent,
                            status: report.status
                        });

                        // Count by disease
                        const disease = aiResponse.data.prediction.disease;
                        summaryData.summary_by_disease[disease] = (summaryData.summary_by_disease[disease] || 0) + 1;
                    }

                    processed++;
                    if (processed === rows.length) {
                        res.json(summaryData);
                    }
                } catch (aiError) {
                    processed++;
                    if (processed === rows.length) {
                        res.json(summaryData);
                    }
                }
            }

            if (rows.length === 0) {
                res.json(summaryData);
            }
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

/**
 * Get all available diseases
 * GET /api/ai/diseases
 */
const getDiseases = async (req, res) => {
    try {
        const response = await axios.get(`${AI_API_URL}/api/diseases`);
        res.json(response.data);
    } catch (error) {
        res.status(503).json({
            error: 'AI Service unavailable',
            details: 'Make sure Python Flask server is running on port 5001'
        });
    }
};

// Export functions
module.exports = {
    predictDisease,
    submitReportWithAI,
    getPredictionForReport,
    batchPredict,
    getWaterborneSummary,
    getDiseases
};
