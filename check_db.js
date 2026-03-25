const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./health_data.db');
db.all('SELECT * FROM alerts', (err, rows) => {
    if (err) console.error(err);
    else console.log(JSON.stringify(rows));
    db.close();
});
