# Entry Tutorial DSL (`.tutorial` Files)

Interactive tutorials in Entry are authored in a plain-text, declarative **Tutorial DSL** — no JavaScript required. Place any `.tutorial` file in this folder (`tutorials/`) and Entry parses and validates it automatically.

## Built-In Tutorials
- **`mazo-resells-y1.tutorial`** — *Mazo Resells — Year 1 (AUD)*: 5 Month 0 setup steps, 45 Australian accounts, 12 chronological months (50 double-entry steps), and 4 End-of-Quarter Quiz checkpoints.

## DSL Grammar Quick Reference

```text
# Comments start with #

TUTORIAL "My Business — Year 1"
  id: my_business_y1
  business: "My Business"
  founder: "Founder Name"
  location: "Australia (AUD · FY 1 Jul 2026 – 30 Jun 2027)"
  currency: AUD
  fiscal_year: 2026-07-01 .. 2027-06-30
  tagline: "Short tagline"
  founder_bio: "Owner background..."
  business_rundown: "What the business does..."
  highlight: "Key skill #1"

ACCOUNTS
  1000  "Cash at Bank"    asset    cash_bank          bucket=cash
  3000  "Owner's Capital" equity   paid_in_capital    bucket=financing
  1590  "Accum. Depr."    asset    ppe                bucket=investing  contra
  5600  "Depreciation"    expense  operating_expense  bucket=none       non_cash
  3900  "Opening Equity"  equity   paid_in_capital    bucket=none       system

SETUP 0.2 "Configure Australian Regional Settings"
  open /settings#system
  requires_admin: true
  action: "Auto-Configure Australia Defaults"
  story: "Why this setup step matters..."
  concept: "Underlying accounting / control concept..."
  instruction: "Step-by-step instruction..."
  expect setting country == "AU" hint "Change Country to Australia (AU) and click Save."
  expect ledger currency == "AUD" hint "System currency should be AUD."
  expect user matthew == "owner" hint "Create user matthew with Business Owner role."
  expect accounts all hint "Provision all required accounts."

MONTH 1 "Opening Month" (Jul 2026) quarter=1
  story: "Month 1 narrative..."

  STEP 1.1 "Owner's Capital Injection" on 2026-07-01
    description: "Owner invests personal savings"
    concept: "Owner contributions increase Cash (Asset) and Equity — not Revenue."
    DR 1000 10000.00
    CR 3000 10000.00

  STEP 12.6 "Year-End Close" on 2027-06-30 year_end_close
    description: "Close nominal accounts into Retained Earnings"
    concept: "Resets temporary Income & Expense accounts to $0.00."

QUIZ Q1 after MONTH 3 badge "Q1 Mastered"
  topic: "Accounting Basics"
  question: "Why is owner capital not revenue?"
  A: "Because cash hasn't cleared"
  B*: "Because owner investments are Equity, not earned trading Revenue"
  explain: "Revenue only comes from selling goods or services to customers."
```

## Automatic Compile-Time Validation
`src/tutorial-dsl.js` checks every `.tutorial` file at load time and rejects:
- Unbalanced journal entries (`Total DR !== Total CR` in exact integer cents)
- References to account codes not declared in `ACCOUNTS`
- Duplicate account codes or invalid account types
- Quizzes without exactly one `*` correct option
