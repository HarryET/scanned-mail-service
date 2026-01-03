# scanned-mail-service

Using CF Workers, Durable Objects, Containers, D1, R2 & Workers AI it takes scanned PDFs/mail, and processes them for full-text search.

## Stack
- **Workers:** PWA, and doc upload api
- **Containers & Durable Objects:** Perform OCR on uploaded docs & extract the first page as a thumbnail
- **D1:** full-text search and document storage
- **R2:** document storage
- **Workers AI:** summerize and extract the data from the mail

## Login & Accounts
This only uses passkeys, and you can disable signups (you should unless you want to have multiple family members with a single printer ig)

## How to upload?
- First get a scanner that can take mail and give you a PDF, something with a double-sided ADF will make life super easy!
- Make sure it can upload the doc somewhere, usually not a CF worker but it could do SMB, etc
- Take the uploaded PDF and submit it to the API
- See your docs in the PWA!

### My Setup
I have:
- HP OfficeJet Pro 9125e
- Raspberry Pi Zero 2 W
- This repo!

The Pi Zero runs diet-pi (<3) with an SMB server, there is then the [`sender.sh`](./sender.sh) file running as a service which when it detects and uploaded file it will POST it and then remove it! The printer has a hotkey setup so when docs are put in the ADF you click one button.
