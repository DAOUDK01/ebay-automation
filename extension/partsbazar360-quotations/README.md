# PartsBazar360 Quotations: Chrome extension

Make quotations and tax invoices for buyers in the PartsBazar360 design. Print them or save them as PDF, and send them on WhatsApp.
It works on its own, with no login, no server and no internet needed. Everything is saved in the Chrome profile it is installed in.

## Install (each team member, about 2 minutes)

1. Unzip `partsbazar360-quotations.zip` into a folder that won't be deleted, for example `Documents\PB360 Quotations`.
2. Open Chrome (or Edge) and go to `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder: the one that contains `manifest.json`.
5. Click the puzzle-piece icon in the toolbar and **pin** "PartsBazar360 Quotations".
6. Click the icon. The first time, enter **your name** and **your initials**, for example AK.

Each person must use different initials. Numbers look like `QT-AK-261217-01`, so two people never make the same number.

## Making a quotation

1. Press **+ New quotation**.
2. Fill in the customer (name and WhatsApp number), the car, and the parts: description, part number, condition, warranty, quantity and price.
3. Choose the VAT option, delivery (deliver or self pickup) and payment (link, cash on delivery, pay at pickup, bank transfer).
4. The document on the right updates as you type. It saves by itself.
5. Press **Print / Save as PDF**. In the print window choose **Save as PDF**. Paper: A4. Margins: None. Turn **Background graphics** on.
6. Under **WhatsApp message**, press **Open in WhatsApp**. The message is ready to send; attach the PDF in the chat.

When the customer pays:
- **Make tax invoice** gives it an `INV-…` number.
- **Mark paid…** puts a PAID stamp on the invoice and prepares the thank-you message.
- **Duplicate** copies a quotation for a new customer.

## Company details

Open **Company details** to check the address, phone and TRN, and to add the **bank details**. Bank details show on documents only once they are filled in.

To give everyone the same details:
1. One person fills them in and presses **Share company details**. This saves a small `.json` file.
2. Send that file to the team.
3. Each member presses **Load company details** and picks the file. Their own name and initials stay as they are.

## Backups (important)

Quotations are stored only in this Chrome profile. Uninstalling the extension or clearing browser data deletes them.
- Press **Back up** on the Quotations page at least once a week and keep the file somewhere safe.
- **Restore** adds quotations from a backup file. It never deletes any.

## Updating

Replace the folder's files with the new version, then press the reload icon on the extension in `chrome://extensions`. Saved quotations stay.
