# Asset finder for Aribase

A web page that looks through your company's projects and finds the work you could license to [Aribase](https://aribase.com), a marketplace that licenses companies' existing data to AI labs. It then answers the questions on Aribase's submission form.

This is an independent tool, not made by or linked to Aribase.

## Use it

1. Open `index.html` in Chrome or Edge on a computer.
2. Choose the folder that holds your projects. Each folder inside it becomes one row.
3. For each row, say who can license the work.
4. Open [Aribase's form](https://aribase.com/sell), tick the kinds of work the page lists, and give the answers it shows. Answer the ones marked "Only you know" yourself.
5. Copy the description, fill in the parts in [brackets], and paste it under "What do you hold?".

Your files stay on your computer. The page is blocked from sending anything (`connect-src 'none'`).

## What it checks

- **Video:** length, HD or 4K, shoot date and caption files. Length and size are read from MP4 and MOV files.
- **Photos and design files:** size, date taken, captions, and how many are RAW camera originals.
- **Code:** languages, lines, and the git history (years, commits, people, reviews).
- **Documents, audio and spreadsheets:** how many, from when, hours of WAV and M4A sound, and rows in CSV and Excel files.

Inside a code project it counts video, sound, documents, Excel files, design files and photos of 4 megapixels or more. Smaller pictures, screenshots, notes and CSV files are taken to be part of the code.

It leaves out stock files, AI-made files and contact lists. It warns about passwords and keys, short or missing git history, commits marked as written with AI tools, and projects with an open-source licence, because you can only license the parts your team wrote.

## Limits

- It cannot tell who owns the work. You answer that, and the client contract often decides it.
- It spots AI-made files by their name or by marks inside them. Many tools leave no mark, and editing can remove it.
- Files kept only in the cloud (Google Drive, OneDrive, Dropbox) are downloaded while it reads them.
- Dates for documents and design files are the day the file was last changed. In a git project they are left out, because git gives every file the day it was copied.
- The questions and amounts match Aribase's form as it was on 29 December 2026. If the form changes, update `AMOUNTS` and `questions` in `index.html`.
- It cannot see chats, emails or support tickets, which Aribase also takes.

## Test it

```
node --test aribase-asset-finder/test.mjs
```

This runs the page in a real browser against real git repos, videos and photos. It needs git, ffmpeg, Python 3 and Playwright with Chromium.

## Font

Geist, copyright 2024 The Geist Project Authors, under the [SIL Open Font License](Geist-OFL.txt).
