# Smart Attendance System

A React + TypeScript web app that takes attendance from a single classroom photo.
Reference photos of students are compared with the classroom photo using a Google Gemini
vision model, and an attendance report is shown instantly.

**Live demo:** https://shubhamguptaxz.github.io/smart-attendance-system/
(each visitor pastes their own free Gemini API key - get one at https://aistudio.google.com/apikey)

## Features
- Student roster with reference photos (saved in the browser's localStorage)
- Upload one classroom photo and analyse it with AI
- Present / Absent / Needs Review report with summary and percentage
- Face boxes drawn on the classroom photo
- Download the report as CSV

## Run locally
**Prerequisites:** Node.js 18+

1. `npm install`
2. Copy `.env.example` to `.env.local` and add your key (optional - you can also paste it in the app):
   `GEMINI_API_KEY=your_key_here`
3. `npm run dev` and open http://localhost:3000

The model name can be changed with `GEMINI_MODEL` in `.env.local` (default `gemini-3.5-flash-lite`).

## How it works
1. Reference photos are shrunk (max 512 px) and stored in localStorage.
2. The classroom photo is shrunk (max 2048 px) and sent once per student together with that student's photo.
3. Gemini answers in a fixed JSON format: `isPresent` and a face bounding box.
4. Requests run 3 at a time with automatic retries. Failed checks become "Needs Review", never "Absent".
5. If two students match the same face, both are flagged "Needs Review".

## Deploy to GitHub Pages
1. Push this project to the `main` branch of your repo.
2. In the repo go to **Settings -> Pages -> Source -> GitHub Actions**.
3. The workflow in `.github/workflows/deploy.yml` builds and publishes the site on every push.

Production builds never contain an API key. Visitors enter their own key, which stays in their browser.

## Privacy and security
- Student photos are biometric data and are sent to Google for analysis. Use only photos you have consent for.
- For a public product with one shared key, add a small backend that holds the key and rate-limits users.
