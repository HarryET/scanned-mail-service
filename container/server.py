import os
import subprocess
import tempfile
import base64
import sys
from flask import Flask, request, jsonify

app = Flask(__name__)

def log(message):
    """Log to stdout for container logs"""
    print(f"[CONTAINER] {message}", flush=True)
    sys.stdout.flush()

@app.route('/health', methods=['GET'])
def health():
    log("Health check received")
    return jsonify({"status": "ok"})

@app.route('/process', methods=['POST'])
def process_pdf():
    log("=== Process request received ===")
    log(f"Request method: {request.method}")
    log(f"Request content type: {request.content_type}")
    log(f"Request files: {list(request.files.keys())}")
    log(f"Request form: {list(request.form.keys())}")

    if 'file' not in request.files:
        log("ERROR: No file in request")
        return jsonify({"error": "No file provided"}), 400

    pdf_file = request.files['file']
    log(f"Received file: {pdf_file.filename}, size: {pdf_file.content_length}")

    with tempfile.TemporaryDirectory() as temp_dir:
        # Save uploaded PDF
        pdf_path = os.path.join(temp_dir, 'input.pdf')
        pdf_file.save(pdf_path)
        log(f"Saved PDF to {pdf_path}")

        # Check file size
        file_size = os.path.getsize(pdf_path)
        log(f"PDF file size: {file_size} bytes")

        # Render PDF pages to PNG
        log("Rendering PDF pages to PNG...")
        try:
            result = subprocess.run([
                'pdftoppm', '-png', '-r', '150',
                pdf_path, os.path.join(temp_dir, 'page')
            ], check=True, capture_output=True, text=True)
            log(f"pdftoppm stdout: {result.stdout}")
            log(f"pdftoppm stderr: {result.stderr}")
        except subprocess.CalledProcessError as e:
            log(f"ERROR: pdftoppm failed: {e.stderr}")
            return jsonify({"error": f"Failed to render PDF: {e.stderr}"}), 500

        # Find all rendered pages
        pages = sorted([f for f in os.listdir(temp_dir) if f.startswith('page-') and f.endswith('.png')])
        log(f"Rendered {len(pages)} pages: {pages}")

        if not pages:
            log("ERROR: No pages rendered from PDF")
            return jsonify({"error": "No pages rendered from PDF"}), 500

        # OCR each page
        log("Running OCR on pages...")
        full_text = []
        for page in pages:
            page_path = os.path.join(temp_dir, page)
            log(f"OCR on {page}...")
            try:
                result = subprocess.run([
                    'tesseract', page_path, 'stdout', '-l', 'eng'
                ], capture_output=True, text=True)
                full_text.append(result.stdout)
                log(f"OCR extracted {len(result.stdout)} chars from {page}")
            except subprocess.CalledProcessError as e:
                log(f"OCR failed for {page}: {e}")
                full_text.append('')

        text_content = '\n\n'.join(full_text)
        log(f"Total OCR text: {len(text_content)} chars")

        # Generate thumbnail from first page
        first_page_path = os.path.join(temp_dir, pages[0])
        thumbnail_path = os.path.join(temp_dir, 'thumbnail.webp')

        log(f"Generating thumbnail from {pages[0]}...")
        try:
            result = subprocess.run([
                'cwebp', '-q', '80', first_page_path, '-o', thumbnail_path
            ], check=True, capture_output=True, text=True)
            log(f"cwebp stdout: {result.stdout}")
            log(f"cwebp stderr: {result.stderr}")
        except subprocess.CalledProcessError as e:
            log(f"ERROR: cwebp failed: {e.stderr}")
            return jsonify({"error": f"Failed to create thumbnail: {e.stderr}"}), 500

        # Read thumbnail as base64
        thumbnail_size = os.path.getsize(thumbnail_path)
        log(f"Thumbnail size: {thumbnail_size} bytes")

        with open(thumbnail_path, 'rb') as f:
            thumbnail_base64 = base64.b64encode(f.read()).decode('utf-8')

        log(f"=== Process complete: {len(pages)} pages, {len(text_content)} chars, {len(thumbnail_base64)} base64 chars ===")

        return jsonify({
            "success": True,
            "text": text_content,
            "thumbnail": thumbnail_base64,
            "pageCount": len(pages)
        })

@app.route('/', methods=['GET', 'POST'])
def root():
    log(f"Root endpoint hit: {request.method}")
    return jsonify({"status": "ok", "message": "PDF Processor container running"})

# Catch-all for debugging
@app.before_request
def log_request():
    log(f"Incoming request: {request.method} {request.path}")

if __name__ == '__main__':
    log("Starting PDF Processor container...")
    app.run(host='0.0.0.0', port=8080)
