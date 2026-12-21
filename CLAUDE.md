# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

A MERN-stack DALL-E image-generation app. Users describe an image, generate it via the OpenAI API, then optionally share it to a public community showcase. It is a two-package monorepo with no shared root `package.json` — `client/` and `server/` are installed and run independently.

## Commands

Run these from within each package directory.

**Server** (`server/`):
- `npm start` — runs `nodemon index`, serving the API on **hardcoded port 8080** (`index.js`).
- `npm test` — `node --test` integration tests in `server/test/`. They run the real Express app (`app.js`) and Mongoose against an in-memory MongoDB (`mongodb-memory-server`), with OpenAI faked via `OPENAI_BASE_URL` and `cloudinary.uploader.upload` stubbed. No `.env` or network needed. There is no lint setup.

**Client** (`client/`):
- `npm run dev` — Vite dev server
- `npm run build` — production build to `client/dist/`
- `npm run preview` — preview the production build

## Architecture

Three-hop data flow for image generation, split across two deployed services:

1. **Generate** — `CreatePost.jsx` POSTs `{ prompt }` to `/api/v1/dalle`. The server calls the OpenAI image API (`openai` v6 SDK, `images.generate` with `dall-e-3`, client created lazily on first request) and returns the image as a base64 string (`response_format: 'b64_json'`). The image lives only in client state at this point.
2. **Share** — `handleSubmit` POSTs `{ name, prompt, photo }` (photo = the base64 data URI) to `/api/v1/post`. The server uploads the base64 to **Cloudinary**, then persists the returned Cloudinary URL (not the base64) to MongoDB via the `Post` model. So MongoDB only ever stores image *URLs*.
3. **Showcase** — `Home.jsx` GETs `/api/v1/post` for all posts and renders them as `Card`s. Search is client-side only (filters the already-fetched array by name/prompt with a 500ms debounce).

### Key conventions

- **API base URLs are hardcoded** to the production deployment (`https://image-generated-ai.vercel.app`) in `Home.jsx` and `CreatePost.jsx` — there is no API env var or proxy. To test against a local server you must edit these URLs by hand. Watch for this when changing the API host.
- **Server entry split**: `server/app.js` builds and exports the Express app (middleware + routes, no side effects); `server/index.js` connects MongoDB and calls `listen`. Tests import `app.js` only.
- **Routes**: `server/app.js` mounts `postRoutes` at `/api/v1/post` and `dalleRoutes` at `/api/v1/dalle`. Each route file is self-contained and configures its own external SDK (OpenAI in `dalleRoutes.js`, Cloudinary in `postRoutes.js`).
- **ESM throughout** — both packages use `"type": "module"`; import paths in the server include the `.js` extension.
- **Client barrel exports** — `page/`, `components/`, `assets/`, `constants/` each export through an `index.js`; import from the directory, not the individual file.
- Styling is **Tailwind** (config in `tailwind.config.cjs`); colors and sizes are largely inline arbitrary values (e.g. `text-[#6469ff]`).

### Dependency security

- `.github/workflows/ci.yml` runs `npm audit --audit-level=moderate` plus the client build and server tests on push to `main`, on PRs, and weekly (to catch newly published advisories).
- `.github/dependabot.yml` opens monthly grouped minor/patch PRs for `client/` and `server/` (security updates still arrive immediately). Tailwind major bumps are ignored until the client is migrated to v4 by hand.
- `server/package.json` has an `overrides` entry forcing `minimatch@^11` under `nodemon` (nodemon pins a vulnerable `^10`). Remove it once nodemon depends on a patched minimatch.

### Deployment

- **Server → Vercel** as a serverless function. `server/vercel.json` routes all requests to `index.js`. Note the app calls `app.listen(8080)` unconditionally, which is ignored under Vercel's serverless runtime. The Node version is pinned by `engines.node` in `server/package.json` (overrides the Vercel dashboard setting; keep it a version Vercel supports and in step with `node-version` in CI). `ignoreCommand` in `vercel.json` skips Vercel builds for commits that don't touch `server/`.
- **Client → Firebase Hosting**. `client/firebase.json` serves `client/dist/` as an SPA (all routes rewritten to `index.html`). Build with `npm run build` before `firebase deploy`.

## Required environment variables (`server/.env`)

`MONGODB_URL`, `OPENAI_API_KEY`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`.
