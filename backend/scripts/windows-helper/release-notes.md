# PrintSafe Helper 1.1.1

Windows x64 installer for direct printing from the PrintSafe PDF Preview Dialog on https://printsafe-37hd.onrender.com.

1. On the Windows PC connected to the shop printers, open **Printer Settings** in PrintSafe and click **Download PrintSafe Helper**. Run the downloaded setup.
2. Choose **Generate Pairing Code** and **Copy Code** in PrintSafe. In the helper, click **Paste Code**, then **Connect Account**. The code expires after five minutes and can be used once.
3. Open the uploaded PDF's preview in PrintSafe, choose a detected printer and settings, then click **Print**. Confirm printing only after checking the paper output.

Upgrade in place by quitting the old helper from the Windows notification area and running the 1.1.1 installer. Your valid pairing is kept.

Disconnect Account now closes the worker's input pipe, waits for any current submission, and then revokes the pairing. The pairing controls return after PrintSafe confirms revocation.

To switch shops, disconnect the current account in the helper or on the Printers page. Wait for confirmation, sign in to the other shop on PrintSafe, and paste its new pairing code into the same helper. A disconnect requested while offline stays pending and resumes when PrintSafe can be reached.

The helper runs for the current Windows user and starts at sign-in. To remove it, confirm disconnection, quit it from the notification area, and uninstall **PrintSafe Helper** in Windows Settings.

The installer is unsigned. Windows or workplace policy may warn or block it. Use only this release's installer and check its SHA-256 using the attached checksum. Windows administrators control exceptions on managed PCs.

This package includes the official Node.js 22.24.0 runtime, unmodified SumatraPDF 3.6.1 Portable x64, and the locked PrintSafe JavaScript dependencies. The installer contains the third-party licenses and notices. Corresponding source is available from the [Node.js release](https://nodejs.org/dist/v22.24.0/) and the [SumatraPDF 3.6.1 release and source tag](https://github.com/sumatrapdfreader/sumatrapdf/releases/tag/3.6.1rel). The SumatraPDF source tree references exact third-party revisions through its submodule metadata.
