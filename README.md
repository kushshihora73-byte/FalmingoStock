# Flamingo Stock Manager (Embroidery Account)

Mobile-first **Embroidery IN / OUT** stock web app with **Red UI theme**, **Google Sheets** backend (Apps Script), **Party Master**, **Party-Wise / Design-Wise** stock tracking, and **strict Over-OUT protection**.

## Features

- **Admin & Karigar Login:** Name + Mobile Number + 4-digit PIN, role-based permissions (`IN`, `OUT`, `Stock`, `History`, `Edit`, `Delete`, `CSV`)
- **IN Entry (Mal Aavyo):**
  - Date (default today)
  - Party Name *(auto-adds new party to `Party_Master`)*
  - Party Chalan No
  - Flamingo Chalan No
  - Design No
  - Unit (`PCS` / `MTR` 2-button toggle)
  - Quantity & Remark
- **OUT Entry (Mal Gayo):**
  - Date (default today)
  - Select Party *(only parties with pending balance > 0)*
  - Searchable pending Chalan / Design / Qty card dropdown
  - Auto-filled locked `Party Chalan No`, `Flamingo Chalan No`, `Design No`, `Unit`
  - **Strict Over-OUT Block:** If available stock is `100 PCS` and someone enters `120`, the field & balance box turn **RED**, the Save button is **disabled**, and Apps Script **also blocks it server-side** inside `LockService`!
  - Partial OUT supported automatically
- **Stock Dashboard:**
  - Separate KPI totals for **Pending PCS** and **Pending MTR** (never mixed!)
  - **Party Wise** & **Design Wise** modes
  - Filters: Search, Party dropdown, Design dropdown, Unit (`All` / `PCS` / `MTR`), Status (`All` / `Pending` / `Completed`)
  - Tap any row for chalan-by-chalan breakdown & quick `+ OUT`
- **Google Sheet Tabs (auto-created by `setupSheet`):**
  - `IN_Entry`, `OUT_Entry`, `Party_Master`, `Stock_PartyWise`, `Stock_DesignWise`, `Users`, `Sessions`

## Setup

1. Create a new Google Sheet named **Flamingo Stock**.
2. Open **Extensions → Apps Script**, replace `Code.gs` with [`google-apps-script/Code.gs`](./google-apps-script/Code.gs).
3. Update `DEFAULT_OWNER` at the top if needed, **Save**, select **`setupSheet`**, and click **Run**.
4. **Deploy → New deployment → Web app** (`Execute as: Me`, `Who has access: Anyone`) and copy the Web App URL.
5. Paste that URL into `SHEET_WEB_APP_URL` inside [`public/stock/config.js`](./public/stock/config.js).
6. Deploy on **Cloudflare Workers Static Assets** (configured for **`https://flamingo.sntrendz.com`** via `wrangler.jsonc`):
   - Connect `kushshihora73-byte/FalmingoStock` in **Cloudflare → Workers & Pages → Create** (or run `npx wrangler login && npx wrangler deploy`).
   - `wrangler.jsonc` automatically attaches the custom domain `flamingo.sntrendz.com` (DNS + SSL managed by Cloudflare) and serves `public/` with `/` redirecting to `/stock/`.
