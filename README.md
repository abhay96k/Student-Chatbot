# AITM Student Help Desk

College-queries chatbot built for Assignment 1, Artificial Intelligence (BCS515B),
Dept. of CSE, AITM Belagavi. A Flask server talks to the OpenAI API; the browser
provides the chat interface.

## Features
- Domain-specific: answers college queries from `data/college_info.md`
- Voice input (browser speech recognition; Chrome or Edge recommended)
- Languages: English, Hindi, Kannada, Marathi
- Chat history saved in the browser (localStorage)
- Clear conversation, delete conversation, download transcript (.txt)

## Folder structure
```
aitm-campus-assistant/
  app.py                  Flask server and OpenAI call
  requirements.txt
  .env.example            copy to .env and add your key
  data/
    college_info.md       college details the bot answers from (edit this)
  templates/
    index.html            page layout
  static/
    css/style.css
    js/app.js             chat logic, history, voice, download
```

## Run it
```
python -m venv venv
venv\Scripts\activate          (Windows)   |   source venv/bin/activate  (Linux/Mac)
pip install -r requirements.txt
copy .env.example .env         (Windows)   |   cp .env.example .env
```
Open `.env`, paste your OpenAI API key, then:
```
python app.py
```
Open http://127.0.0.1:5000 in Chrome.

## Before the demo
1. Replace every `[EDIT]` item in `data/college_info.md` with real details.
2. Take screenshots: a normal question, a Kannada/Hindi question, voice input,
   history sidebar, and the downloaded transcript.

## Notes
- Voice input needs microphone permission. Kannada/Marathi recognition depends
  on the browser; Chrome supports them.
- The API key stays on the server and is never sent to the browser.
