const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./health_data.db');
db.all('SELECT * FROM official_reports', (err, rows) => {
    if (err) console.error(err);
    else console.log(JSON.stringify(rows));
    db.all('SELECT * FROM alerts', (err2, rows2) => {
        if (err2) console.error(err2);
        else console.log('ALERTS:', JSON.stringify(rows2));
        db.close();
    });
});
