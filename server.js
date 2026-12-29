const app = require('./src/app');
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`PHZO device checker complaints running on port ${port}`));
