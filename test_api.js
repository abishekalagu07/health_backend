const axios = require('axios');
async function test() {
    try {
        const response = await axios.get('http://localhost:5000/api/alerts?target=worker');
        console.log('Worker Alerts:', JSON.stringify(response.data));
        const resPublic = await axios.get('http://localhost:5000/api/alerts?target=public');
        console.log('Public Alerts:', JSON.stringify(resPublic.data));
    } catch (e) {
        console.error(e.message);
    }
}
test();
