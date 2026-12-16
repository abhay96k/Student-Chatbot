"""AITM Campus Assistant - Flask backend.

Receives the chat so far from the browser, adds the college knowledge base and
language instruction as a system prompt, calls the Gemini API and returns the
reply as JSON.
"""
import base64
import binascii
import io
import mimetypes
import os
import zipfile
from pathlib import Path
import xml.etree.ElementTree as ET

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from google import genai
from google.genai import errors, types
from werkzeug.exceptions import RequestEntityTooLarge

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
MAX_HISTORY = 20          # messages sent to the model per request
MAX_MESSAGE_CHARS = 1500  # per user message
MAX_ATTACHMENTS = 5       # per message
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024  # 10 MB per file
MAX_TEXT_CHARS = 30000    # extracted text limit per text/doc attachment

INLINE_MIME_PREFIXES = ("image/", "audio/", "video/")
INLINE_EXACT_MIMES = {"application/pdf"}
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TEXT_EXTENSIONS = {
    ".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".css",
    ".js", ".ts", ".jsx", ".tsx", ".py", ".java", ".c", ".cpp", ".h", ".cs",
    ".go", ".rs", ".rb", ".php", ".sh", ".bat", ".ps1", ".sql", ".yaml",
    ".yml", ".ini", ".cfg", ".env", ".log",
}

LANGUAGES = {
    "en": "English",
    "hi": "Hindi",
    "kn": "Kannada",
    "mr": "Marathi",
}

app = Flask(__name__, static_folder="public/static", static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024
_client = None


@app.errorhandler(RequestEntityTooLarge)
def handle_large_request(_exc):
    return jsonify(error="Attached files are too large (max 25 MB total per request)."), 413


def extract_docx_text(raw_bytes):
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            xml_bytes = zf.read("word/document.xml")
    except (zipfile.BadZipFile, KeyError) as exc:
        raise ValueError("Could not read .docx file.") from exc

    root = ET.fromstring(xml_bytes)
    paragraphs = []
    for para in root.iter():
        if para.tag.endswith("}p"):
            texts = [el.text for el in para.iter() if el.tag.endswith("}t") and el.text]
            if texts:
                paragraphs.append("".join(texts))
    return "\n".join(paragraphs)


def attachment_to_part(att):
    if not isinstance(att, dict):
        raise ValueError("Invalid attachment format.")

    name = Path(str(att.get("name") or "file")).name[:120]
    raw_b64 = str(att.get("data") or "").strip()
    if not raw_b64:
        raise ValueError(f"Attachment '{name}' has no file data.")
    if "," in raw_b64 and raw_b64.startswith("data:"):
        raw_b64 = raw_b64.split(",", 1)[1]

    try:
        raw_bytes = base64.b64decode(raw_b64, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"Attachment '{name}' has invalid base64 data.") from exc

    if len(raw_bytes) > MAX_ATTACHMENT_BYTES:
        raise ValueError(f"Attachment '{name}' exceeds the 10 MB limit.")

    mime_type = str(att.get("mime_type") or "").split(";")[0].strip().lower()
    if not mime_type or mime_type == "application/octet-stream":
        guessed, _ = mimetypes.guess_type(name)
        mime_type = (guessed or "application/octet-stream").lower()

    ext = Path(name).suffix.lower()

    if mime_type.startswith(INLINE_MIME_PREFIXES) or mime_type in INLINE_EXACT_MIMES:
        return types.Part.from_bytes(data=raw_bytes, mime_type=mime_type)

    if ext == ".docx" or mime_type == DOCX_MIME:
        text = extract_docx_text(raw_bytes)
        if not text.strip():
            raise ValueError(f"Document '{name}' contains no readable text.")
        return types.Part.from_text(text=f"[Attached document: {name}]\n{text[:MAX_TEXT_CHARS]}")

    is_likely_text = (
        mime_type.startswith("text/")
        or mime_type in ("application/json", "application/xml", "application/javascript")
        or ext in TEXT_EXTENSIONS
        or (b"\x00" not in raw_bytes[:4096])
    )
    if is_likely_text:
        text = raw_bytes.decode("utf-8", errors="replace")
        return types.Part.from_text(text=f"[Attached file: {name}]\n{text[:MAX_TEXT_CHARS]}")

    raise ValueError(
        f"Unsupported file type for '{name}' ({mime_type}). "
        "Supported: images, PDFs, DOCX, audio, video, and text/code files."
    )


def get_client():
    global _client
    key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
    if not key:
        return None
    if _client is None:
        _client = genai.Client(api_key=key)
    return _client


def load_college_info():
    path = BASE_DIR / "data" / "college_info.md"
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return ""


def build_system_prompt(lang_code):
    language = LANGUAGES.get(lang_code, "English")
    info = load_college_info()
    return (
        "You are the student help desk assistant for Angadi Institute of Technology "
        "and Management (AITM), Belagavi. You answer questions from students about "
        "admissions, academics, exams, timetables, fees, scholarships, hostel, "
        "transport, library, placements and campus life.\n\n"
        "Rules:\n"
        "- Use the college information below as your main source. If the answer is "
        "not there, say you are not sure and suggest contacting the relevant office "
        "instead of guessing dates, fees or phone numbers.\n"
        "- For general academic questions (VTU syllabus topics, study tips, "
        "career guidance) you may answer from general knowledge.\n"
        "- When the student attaches images, PDFs, or documents, examine them "
        "carefully and answer based on both the attached content and the college information.\n"
        "- Keep answers short and clear. Use short lists when listing steps.\n"
        f"- Reply in {language}. If the student writes in a different language, "
        f"still reply in {language}.\n\n"
        "College information:\n"
        f"{info}"
    )


@app.route("/")
def index():
    return render_template("index.html", languages=LANGUAGES)


@app.route("/api/chat", methods=["POST"])
def chat():
    data = request.get_json(silent=True) or {}
    messages = data.get("messages")
    lang = data.get("language", "en")

    if not isinstance(messages, list) or not messages:
        return jsonify(error="No messages received."), 400

    clean = []
    for m in messages[-MAX_HISTORY:]:
        role = m.get("role")
        content = str(m.get("content", "")).strip()[:MAX_MESSAGE_CHARS]
        raw_atts = m.get("attachments") or []
        if not isinstance(raw_atts, list):
            return jsonify(error="Invalid attachments field."), 400
        if len(raw_atts) > MAX_ATTACHMENTS:
            return jsonify(error=f"You can attach up to {MAX_ATTACHMENTS} files per message."), 400
        if role in ("user", "assistant") and (content or raw_atts):
            clean.append({"role": role, "content": content, "attachments": raw_atts})

    if not clean or clean[-1]["role"] != "user":
        return jsonify(error="Last message must be from the user."), 400

    client = get_client()
    if client is None:
        return jsonify(error="Server is missing GEMINI_API_KEY. Add it to the .env file."), 503

    contents = []
    for m in clean:
        parts = []
        for att in m["attachments"]:
            try:
                parts.append(attachment_to_part(att))
            except ValueError as exc:
                return jsonify(error=str(exc)), 400
        text = m["content"] or ("Please examine the attached file(s) and help me." if parts else "")
        if text:
            parts.append(types.Part.from_text(text=text))
        contents.append(
            types.Content(
                role="model" if m["role"] == "assistant" else "user",
                parts=parts,
            )
        )

    try:
        result = client.models.generate_content(
            model=MODEL,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=build_system_prompt(lang),
                temperature=0.4,
                max_output_tokens=600,
            ),
        )
        reply = (result.text or "").strip()
        if not reply:
            return jsonify(error="The AI service returned an empty response. Please try again."), 502
        return jsonify(reply=reply)
    except errors.APIError as exc:
        app.logger.error("Gemini API error: %s", exc)
        return jsonify(error="The AI service could not answer right now. Please try again."), 502


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.getenv("PORT", 5000)), debug=True)
