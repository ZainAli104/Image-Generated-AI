// Integration tests for the API. They run the real Express app and real
// Mongoose against an in-memory MongoDB, so dependency upgrades (express,
// body-parser, qs, mongoose, openai, ...) are exercised end to end.
// External services are replaced: OpenAI with a local fake HTTP server,
// Cloudinary with a stubbed upload function. No network or .env needed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { v2 as cloudinary } from 'cloudinary';

import app from '../app.js';
import Post from '../mongodb/models/post.js';

const FAKE_B64 = Buffer.from('fake-png-bytes').toString('base64');

let mongod;
let apiServer;
let baseUrl;
let openaiServer;
let openaiRequests = [];
let openaiShouldFail = false;
let cloudinaryUploads = [];
let cloudinaryShouldFail = false;

const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

before(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());

  // Fake OpenAI images endpoint. The SDK honours OPENAI_BASE_URL, and the
  // route builds its client lazily on the first request, so setting the env
  // here (before any request) is enough.
  openaiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      openaiRequests.push({ method: req.method, url: req.url, body: JSON.parse(body || '{}') });
      res.setHeader('content-type', 'application/json');
      if (openaiShouldFail) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'Your prompt was rejected', type: 'invalid_request_error' } }));
        return;
      }
      res.end(JSON.stringify({ created: Date.now(), data: [{ b64_json: FAKE_B64 }] }));
    });
  });
  const openaiPort = await listen(openaiServer);
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${openaiPort}/v1`;
  process.env.OPENAI_API_KEY = 'test-key';

  cloudinary.uploader.upload = async (photo) => {
    if (cloudinaryShouldFail) throw new Error('cloudinary down');
    cloudinaryUploads.push(photo);
    return { url: `https://res.cloudinary.com/test/image/upload/${cloudinaryUploads.length}.png` };
  };

  apiServer = http.createServer(app);
  baseUrl = `http://127.0.0.1:${await listen(apiServer)}`;
});

after(async () => {
  await new Promise((r) => apiServer.close(r));
  await new Promise((r) => openaiServer.close(r));
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Post.deleteMany({});
  openaiRequests = [];
  openaiShouldFail = false;
  cloudinaryUploads = [];
  cloudinaryShouldFail = false;
});

const postJson = (path, body) =>
  fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('GET / responds with the health message', async () => {
  const res = await fetch(`${baseUrl}/`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'Hello from dall - e');
});

test('responses include CORS headers so the Firebase-hosted client can call the API', async () => {
  const res = await fetch(`${baseUrl}/api/v1/post`, { headers: { origin: 'https://example.web.app' } });
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
});

test('GET /api/v1/dalle responds with a greeting', async () => {
  const res = await fetch(`${baseUrl}/api/v1/dalle`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { message: 'Hello from DALL-E!' });
});

test('POST /api/v1/dalle forwards the prompt to OpenAI and returns the base64 image', async () => {
  const res = await postJson('/api/v1/dalle', { prompt: 'a cat astronaut' });

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { photo: FAKE_B64 });

  assert.equal(openaiRequests.length, 1);
  const [call] = openaiRequests;
  assert.equal(call.method, 'POST');
  assert.equal(call.url, '/v1/images/generations');
  assert.equal(call.body.prompt, 'a cat astronaut');
  assert.equal(call.body.model, 'dall-e-3');
  assert.equal(call.body.response_format, 'b64_json');
});

test('POST /api/v1/dalle returns 500 with the OpenAI error message on failure', async () => {
  openaiShouldFail = true;
  const res = await postJson('/api/v1/dalle', { prompt: 'something rejected' });

  assert.equal(res.status, 500);
  assert.match(await res.text(), /Your prompt was rejected/);
});

test('POST /api/v1/post uploads to Cloudinary and stores only the URL in MongoDB', async () => {
  const photo = `data:image/jpeg;base64,${FAKE_B64}`;
  const res = await postJson('/api/v1/post', { name: 'Zain', prompt: 'a cat astronaut', photo });

  assert.equal(res.status, 201);
  const { success, data } = await res.json();
  assert.equal(success, true);
  assert.equal(data.name, 'Zain');
  assert.equal(data.photo, 'https://res.cloudinary.com/test/image/upload/1.png');

  assert.deepEqual(cloudinaryUploads, [photo]);

  const stored = await Post.find({}).lean();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].photo, 'https://res.cloudinary.com/test/image/upload/1.png');
});

test('POST /api/v1/post accepts large base64 payloads (well over the default 100kb body limit)', async () => {
  const bigPhoto = `data:image/png;base64,${'A'.repeat(5 * 1024 * 1024)}`;
  const res = await postJson('/api/v1/post', { name: 'Zain', prompt: 'big', photo: bigPhoto });

  assert.equal(res.status, 201);
  assert.equal(cloudinaryUploads[0].length, bigPhoto.length);
});

test('POST /api/v1/post returns 500 and stores nothing when the Cloudinary upload fails', async () => {
  cloudinaryShouldFail = true;
  const res = await postJson('/api/v1/post', { name: 'Zain', prompt: 'x', photo: 'data:,' });

  assert.equal(res.status, 500);
  assert.equal((await res.json()).success, false);
  assert.equal(await Post.countDocuments(), 0);
});

test('POST rejects malformed JSON with a 400', async () => {
  const res = await fetch(`${baseUrl}/api/v1/post`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"name": ',
  });
  assert.equal(res.status, 400);
  assert.equal(await Post.countDocuments(), 0);
});

test('GET /api/v1/post returns every stored post', async () => {
  await Post.create([
    { name: 'A', prompt: 'first', photo: 'https://example.com/1.png' },
    { name: 'B', prompt: 'second', photo: 'https://example.com/2.png' },
  ]);

  const res = await fetch(`${baseUrl}/api/v1/post`);
  assert.equal(res.status, 200);
  const { success, data } = await res.json();
  assert.equal(success, true);
  assert.deepEqual(data.map((p) => p.prompt).sort(), ['first', 'second']);
});
