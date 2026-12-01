import express from 'express';
import cors from 'cors';

import dalleRoutes from './routes/dalleRoutes.js';
import postRoutes from './routes/postRoutes.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

app.use('/api/v1/post', postRoutes);
app.use('/api/v1/dalle', dalleRoutes);

app.get('/', async (req, res) => {
    res.send("Hello from dall - e")
})

export default app;
