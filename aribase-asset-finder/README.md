# Asset finder for Aribase

A web page that looks through your company's projects and finds the work you could license to [Aribase](https://aribase.com), a marketplace that licenses companies' existing data to AI labs. It then writes the answers for Aribase's submission form.

This is an independent tool, not made by or linked to Aribase.

## Use it

1. Open `index.html` in Chrome or Edge on a computer.
2. Choose the folder that holds your projects. Each folder inside it becomes one row.
3. For each row, say who can license the work.
4. Copy the answers, fill in the parts in [brackets], and paste them into [Aribase's form](https://aribase.com/sell).

Your files stay on your computer. The page is blocked from sending anything (`connect-src 'none'`).

## What it checks

- **Video:** length, 4K and shoot date, read from MP4 and MOV files.
- **Photos and design files:** size, date taken, and how many are RAW camera originals.
- **Code:** languages, lines, and the git history (years, commits, people, reviews).
- **Documents, audio and spreadsheets:** how many, and from when.

It leaves out stock files, AI-made files and contact lists. It warns about passwords and keys, short or missing git history, commits marked as written with AI tools, and open-source projects that are not yours.

## Limits

- It cannot tell who owns the work. You answer that, and the client contract often decides it.
- It spots AI-made files by their name or by marks inside them. Many tools leave no mark, and editing can remove it.
- Files kept only in the cloud (Google Drive, OneDrive, Dropbox) are downloaded while it reads them.
- Dates for documents and design files are the day the file was last changed.
- The form questions for video and spreadsheets are a best guess. The others follow the questions Aribase describes on its site.

## Test it

```
node --test aribase-asset-finder/test.mjs
```

This runs the page in a real browser against real git repos, videos and photos. It needs git, ffmpeg, Python 3 and Playwright with Chromium.

## Font

Geist, copyright 2024 The Geist Project Authors, under the [SIL Open Font License](Geist-OFL.txt).
