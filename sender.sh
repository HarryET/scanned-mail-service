#!/bin/bash

set -euo pipefail

DIR="/mnt/mailshare"
CONFIG="/etc/mailserver/config.json"
LOG_FILE="/var/log/mailserver/sender.log"
MAX_RETRIES=5
RETRY_DELAY=5

# Required commands
REQUIRED_COMMANDS=(
    "jq"
    "curl"
    "inotifywait"
)

# Logging function
log() {
    local level="$1"
    shift
    echo "$(date '+%Y-%m-%d %H:%M:%S') [$level] $*" | tee -a "$LOG_FILE" 2>/dev/null || echo "$(date '+%Y-%m-%d %H:%M:%S') [$level] $*"
}

# Check prerequisites
check_prerequisites() {
    local missing=()
    
    log "INFO" "Checking prerequisites..."
    
    for cmd in "${REQUIRED_COMMANDS[@]}"; do
        if ! command -v "$cmd" &> /dev/null; then
            missing+=("$cmd")
        fi
    done
    
    if [ ${#missing[@]} -ne 0 ]; then
        log "ERROR" "Missing required commands: ${missing[*]}"
        log "ERROR" ""
        log "ERROR" "Install missing dependencies with:"
        log "ERROR" "  sudo apt-get update"
        log "ERROR" "  sudo apt-get install -y jq curl inotify-tools"
        return 1
    fi
    
    # Check config file exists
    if [ ! -f "$CONFIG" ]; then
        log "ERROR" "Config file not found: $CONFIG"
        log "ERROR" ""
        log "ERROR" "Create config file with:"
        log "ERROR" '  sudo mkdir -p /etc/mailserver'
        log "ERROR" '  echo '\''{"url": "https://your-worker.workers.dev/mail", "auth": "Bearer sk_your_api_key"}'\'' | sudo tee /etc/mailserver/config.json'
        return 1
    fi
    
    # Check watch directory exists
    if [ ! -d "$DIR" ]; then
        log "ERROR" "Watch directory not found: $DIR"
        log "ERROR" ""
        log "ERROR" "Create directory with:"
        log "ERROR" "  sudo mkdir -p $DIR"
        return 1
    fi
    
    log "INFO" "All prerequisites satisfied"
    return 0
}

# Extract URL and auth from config
load_config() {
    URL=$(jq -r .url "$CONFIG")
    AUTH=$(jq -r .auth "$CONFIG")
    
    if [ -z "$URL" ] || [ "$URL" = "null" ]; then
        log "ERROR" "URL not configured in $CONFIG"
        return 1
    fi
    
    if [ -z "$AUTH" ] || [ "$AUTH" = "null" ]; then
        log "ERROR" "Auth not configured in $CONFIG"
        return 1
    fi
    
    log "INFO" "Config loaded: $URL"
    return 0
}

# Function to make HTTP request with retries
http_request() {
    local method="$1"
    local endpoint="$2"
    shift 2
    local attempt=1
    local response
    local http_code

    while [ $attempt -le $MAX_RETRIES ]; do
        echo "$(date '+%Y-%m-%d %H:%M:%S') [DEBUG] Attempt $attempt/$MAX_RETRIES: $method $endpoint" >> "$LOG_FILE"
        
        response=$(curl -s -w "\n%{http_code}" -X "$method" \
            -H "Authorization: $AUTH" \
            "$@" \
            "${URL}${endpoint}" 2>&1) || true
        
        http_code=$(echo "$response" | tail -n1)
        response=$(echo "$response" | sed '$d')
        
        if [[ "$http_code" =~ ^2[0-9][0-9]$ ]]; then
            echo "$response"
            return 0
        fi
        
        log "WARN" "Request failed (HTTP $http_code): $response"
        
        if [ $attempt -lt $MAX_RETRIES ]; then
            log "INFO" "Retrying in ${RETRY_DELAY}s..."
            sleep $RETRY_DELAY
        fi
        
        attempt=$((attempt + 1))
    done
    
    log "ERROR" "Request failed after $MAX_RETRIES attempts"
    return 1
}

# Function to process a single PDF file
process_file() {
    local file="$1"
    local filename=$(basename "$file")
    
    log "INFO" "Processing file: $filename"
    
    # Upload PDF to server (container handles OCR and thumbnail)
    log "INFO" "Uploading to server..."
    local upload_response
    upload_response=$(http_request POST "" -F "file=@$file") || {
        log "ERROR" "Failed to upload"
        return 1
    }
    
    local letter_id
    letter_id=$(echo "$upload_response" | jq -r '.letterId') || {
        log "ERROR" "Failed to parse letterId from response: $upload_response"
        return 1
    }
    
    if [ -z "$letter_id" ] || [ "$letter_id" = "null" ]; then
        log "ERROR" "No letterId in response: $upload_response"
        return 1
    fi
    
    log "INFO" "Successfully uploaded: $filename (ID: $letter_id)"
    return 0
}

# Main execution
main() {
    mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
    
    log "INFO" "Mail sender starting..."
    
    if ! check_prerequisites; then
        exit 1
    fi
    
    if ! load_config; then
        exit 1
    fi
    
    log "INFO" "Monitoring $DIR for new PDF files..."
    
    inotifywait -m -e close_write --format '%f' "$DIR" | while read FILENAME
    do
        FILE="$DIR/$FILENAME"
        
        if [[ ! "$FILENAME" =~ \.pdf$ ]]; then
            log "DEBUG" "Skipping non-PDF file: $FILENAME"
            continue
        fi
        
        if [ -f "$FILE" ]; then
            if process_file "$FILE"; then
                log "INFO" "Removing processed file: $FILENAME"
                rm -f "$FILE"
            else
                log "ERROR" "Failed to process $FILENAME, leaving file in place"
            fi
        fi
    done
}

main "$@"