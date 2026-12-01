import * as dotenv from 'dotenv';

import app from './app.js';
import connetDB from './mongodb/connect.js';

dotenv.config();

const startServer = async () => {
    try {
        connetDB(process.env.MONGODB_URL);
        app.listen(8080, () => console.log('Server has started on port http://localhost:8080'));
    } catch (error) {
        console.log(error);
    }
}

startServer();
