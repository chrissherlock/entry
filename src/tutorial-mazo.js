export const MAZO_TUTORIAL_KEY = 'mazo_resells_y1';
export const MAZO_FISCAL_YEAR_START = '2026-07-01';
export const MAZO_FISCAL_YEAR_END = '2027-06-30';

export const MAZO_BACKGROUND = {
  businessName: 'Mazo Resells',
  founderName: 'Matthew Sherlock',
  location: 'Australia (AUD · FY 1 Jul 2026 – 30 Jun 2027)',
  tagline: 'Sneakers, Streetwear & Vintage Clothing — Built the Right Way From Day 1',
  founderBio:
    'Matthew Sherlock is a young Australian entrepreneur full of vim and vigour. He has a great eye for rare sneakers, hype streetwear, and vintage clothing, and the drive to turn his passion into a real business. Like most first-time founders, Matthew is starting out with very little formal accounting experience — but he is determined to break into the reselling industry the right way: clean books, honest GST reporting, real profit tracking, and zero guesswork.',
  businessRundown:
    'Mazo Resells starts solo in Matthew\'s bedroom with $10,000 of personal savings, an $8,000 startup loan from his parents, an ABN with GST registration, a DSLR photography rig, UV counterfeit-detection lights, and a Shopify storefront. Over 12 action-packed months, you\'ll guide Mazo Resells through its first online sneaker drop, Japanese streetwear imports, surviving real operational setbacks (counterfeit traps, water-damaged boxes, a bankrupt B2B client, and a chargeback), going viral on TikTok & Instagram, running a Sneakerland convention booth with consignment sales, hiring his first employees (Chloe and Liam), and opening Mazo Resells\' first physical retail boutique!',
  highlights: [
    'Separate personal money from business money (Owner\'s Capital vs. Owner\'s Drawings)',
    'Master Australian GST (GST Collected, GST Paid Clearing, and quarterly BAS refunds)',
    'Track real Inventory, Landed Import Costs, COGS, and inventory write-downs',
    'Handle agency Consignment sales, VIP Pre-Order liabilities, and Bad Debt write-offs',
    'Run real Australian payroll (PAYG Withholding, 11.5% Superannuation & Annual Leave)',
    'Learn the golden rule of business finance: why Profit does NOT equal Cash',
  ],
};

export const MAZO_SETUP_STEPS = [
  {
    id: '0.1',
    title: 'Catalog Admin: Create the "Mazo Resells" System Database',
    targetUrl: '/systems',
    requiresAdmin: false,
    story:
      'In Entry\'s Database-Per-System architecture, every business lives in its own isolated SQLite database. First, sign in as the Catalog Administrator ("System Administration Only") to provision a dedicated database (tutorial-mazo-resells.db) for Mazo Resells, then sign into that system.',
    concept:
      'The Catalog Administrator (catalog.db) manages creating, backing up, archiving, and deleting isolated business databases without mixing credentials with individual company books.',
    actionLabel: 'Continue (Signed Into Mazo Resells)',
    instructions: [
      'On the login screen, enter your Catalog Administrator credentials and click "System Administration Only (Manage Systems)".',
      'Create and provision the isolated "Tutorial: Mazo Resells (Year 1)" database, then sign into it to continue to Step 0.2.',
    ],
  },
  {
    id: '0.2',
    title: 'Configure Australian Regional Settings',
    targetUrl: '/settings#system',
    requiresAdmin: true,
    story:
      'Mazo Resells operates in Australia: prices are in AUD, dates are DD/MM/YYYY, and transactions are timestamped in Australian time (Australia/Sydney). Setting System Defaults ensures every user in Mazo Resells inherits Australian standards automatically.',
    concept:
      'Entry stores all timestamps in UTC internally and formats them using System or User regional settings. Configuring Australia (AU), AUD, en-AU, and Australia/Sydney once keeps every report, receipt, and audit log consistent.',
    actionLabel: 'Auto-Configure Australia Defaults',
    instructions: [
      'In the right pane (Settings → System), select Country: Australia (AU).',
      'Confirm Timezone (Australia/Sydney), Locale (en-AU), Date Format (DD/MM/YYYY), and Default Currency (AUD), then click Save — or click Auto-Configure below.',
    ],
  },
  {
    id: '0.3',
    title: 'Verify Isolated System & Fiscal Year (AUD · Accrual)',
    targetUrl: '/?tab=operations',
    requiresAdmin: true,
    story:
      'Now that Mazo Resells is running in its own isolated database (tutorial-mazo-resells.db), let\'s confirm its accounting basis (Accrual), currency (AUD), and Australian Financial Year (1 July 2026 – 30 June 2027).',
    concept:
      'Accrual accounting records income when earned and expenses when incurred (not just when cash moves). Keeping Mazo Resells in its own database isolates its Chart of Accounts, GST, attachments, and Financial Statements from your real books.',
    actionLabel: 'Verify Mazo Resells System Settings',
    instructions: [
      'Check the active system badge in the top bar ("Tutorial: Mazo Resells (Year 1) (AUD)") and review Fiscal Periods in Operations.',
      'Click "Verify Mazo Resells System Settings" below to confirm the tutorial database is ready.',
    ],
  },
  {
    id: '0.4',
    title: 'Set Up the Australian Chart of Accounts (44 Accounts)',
    targetUrl: '/?tab=accounts',
    requiresAdmin: false,
    story:
      'A real Australian sneaker & streetwear business needs more than basic starter accounts. Matthew needs dedicated accounts for GST Collected & GST Paid (Clearing), Merchandise Inventory, Consignor Payable, Unearned Pre-Order Revenue, Studio Equipment + Accumulated Depreciation, PAYG Withholding, Superannuation, Annual Leave Provision, and Owner\'s Drawings.',
    concept:
      'A well-designed Chart of Accounts groups Assets (1xxx), Liabilities (2xxx), Equity (3xxx), Revenue (4xxx), and COGS/Expenses (5xxx), and tags Contra-Accounts (like Accumulated Depreciation and Owner\'s Drawings) and Cash-Flow Buckets so Financial Statements generate automatically.',
    actionLabel: 'Verify & Provision 44 Australian Accounts',
    instructions: [
      'Click "Verify & Provision 44 Australian Accounts" below to ensure every required Australian account is ready in Mazo Resells.',
      'Inspect the Chart of Accounts table on the right — notice the Assets, Liabilities, Equity, Income, and Expense badges and Contra tags!',
    ],
  },
  {
    id: '0.5',
    title: 'Create Matthew Sherlock\'s Business Owner Account',
    targetUrl: '/settings#users',
    requiresAdmin: true,
    story:
      'Good internal controls mean Matthew shouldn\'t do daily sneaker drops under the system Admin login. Let\'s create a dedicated "Business Owner" account for Matthew Sherlock (username: matthew) inside Mazo Resells.',
    concept:
      'Separation of Roles: the Business Owner role gives Matthew full control over his business books (transactions, reports, AP/AR, inventory, payroll, year-end close) without IT admin access, while Database-Per-System isolation keeps every other business completely separate.',
    actionLabel: 'Auto-Create Matthew (Business Owner)',
    instructions: [
      'Look at Settings → Users on the right: notice the predefined accounting roles including Business Owner.',
      'Click "Auto-Create Matthew" below to create matthew (password: mazoresells) with the Business Owner role — then begin Month 1!',
    ],
  },
];

export const MAZO_ACCOUNTS = [
  // Assets
  { code: '1000', name: 'Cash at Bank', type: 'asset', subtype: 'cash_bank', cashFlowBucket: 'cash', isContra: false, isNonCash: false },
  { code: '1010', name: 'Cash on Hand (Float)', type: 'asset', subtype: 'cash_bank', cashFlowBucket: 'cash', isContra: false, isNonCash: false },
  { code: '1150', name: 'Accounts Receivable', type: 'asset', subtype: 'current_asset', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '1200', name: 'Merchandise Inventory', type: 'asset', subtype: 'current_asset', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '1300', name: 'Prepaid Subscriptions', type: 'asset', subtype: 'current_asset', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '1400', name: 'Rental Security Bond', type: 'asset', subtype: 'other_asset', cashFlowBucket: 'investing', isContra: false, isNonCash: false },
  { code: '1500', name: 'Store & Studio Equipment', type: 'asset', subtype: 'ppe', cashFlowBucket: 'investing', isContra: false, isNonCash: false },
  { code: '1550', name: 'Leasehold Improvements', type: 'asset', subtype: 'ppe', cashFlowBucket: 'investing', isContra: false, isNonCash: false },
  { code: '1590', name: 'Accumulated Depreciation - Equipment', type: 'asset', subtype: 'ppe', cashFlowBucket: 'investing', isContra: true, isNonCash: false },
  { code: '1600', name: 'Intangible Assets - Trademarks', type: 'asset', subtype: 'intangible', cashFlowBucket: 'investing', isContra: false, isNonCash: false },

  // Liabilities
  { code: '2000', name: 'Accounts Payable', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2050', name: 'Consignor Payable', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2100', name: 'Unearned Pre-Order Revenue', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2200', name: 'GST Collected', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2210', name: 'GST Paid (Clearing)', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: true, isNonCash: false },
  { code: '2300', name: 'PAYG Withholding Payable', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2310', name: 'Superannuation Payable', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2320', name: 'Provision for Annual Leave', type: 'liability', subtype: 'current_liability', cashFlowBucket: 'operating', isContra: false, isNonCash: false },
  { code: '2500', name: 'Loan Payable - Startup Loan', type: 'liability', subtype: 'long_term_liability', cashFlowBucket: 'financing', isContra: false, isNonCash: false },
  { code: '2510', name: 'Loan Payable - Store Fit-Out', type: 'liability', subtype: 'long_term_liability', cashFlowBucket: 'financing', isContra: false, isNonCash: false },

  // Equity
  { code: '3000', name: "Owner's Capital", type: 'equity', subtype: 'paid_in_capital', cashFlowBucket: 'financing', isContra: false, isNonCash: false },
  { code: '3100', name: "Owner's Drawings", type: 'equity', subtype: 'dividends_draws', cashFlowBucket: 'financing', isContra: true, isNonCash: false },
  { code: '3200', name: 'Retained Earnings', type: 'equity', subtype: 'retained_earnings', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '3900', name: 'Opening Balance Equity', type: 'equity', subtype: 'paid_in_capital', cashFlowBucket: 'none', isContra: false, isNonCash: false, isSystem: true },

  // Revenue
  { code: '4000', name: 'Sales Revenue', type: 'income', subtype: 'operating_revenue', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '4100', name: 'Consignment Commission Revenue', type: 'income', subtype: 'operating_revenue', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '4200', name: 'Purchase Discounts Received', type: 'income', subtype: 'non_operating_revenue', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '4900', name: 'Sales Returns & Chargebacks', type: 'income', subtype: 'operating_revenue', cashFlowBucket: 'none', isContra: true, isNonCash: false },

  // COGS & Expenses
  { code: '5000', name: 'Cost of Goods Sold', type: 'expense', subtype: 'cogs', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5050', name: 'Inventory Loss / Fraud Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5060', name: 'Inventory Write-Down Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5100', name: 'Packaging & Shipping Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5150', name: 'Merchant Fees', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5200', name: 'Advertising & Marketing Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5250', name: 'Event & Booth Fees Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5300', name: 'Software & Subscriptions Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5400', name: 'Wages & Salaries Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5410', name: 'Superannuation Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5420', name: 'Annual Leave Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5430', name: "Workers' Comp Insurance Expense", type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5500', name: 'Store Rent Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5600', name: 'Depreciation Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: true },
  { code: '5700', name: 'Bad Debt Expense', type: 'expense', subtype: 'operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5800', name: 'Interest Expense', type: 'expense', subtype: 'non_operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
  { code: '5900', name: 'Loss on Disposal of Asset', type: 'expense', subtype: 'non_operating_expense', cashFlowBucket: 'none', isContra: false, isNonCash: false },
];

export const MAZO_MONTHS = [
  {
    month: 1,
    quarter: 1,
    calendarLabel: 'Jul 2026',
    title: 'Bedroom Setup & Initial Sourcing (Solo Operator)',
    story:
      'Matthew registers Mazo Resells (ABN + GST), opens a business bank account, invests $10,000 of personal savings, and secures an $8,000 startup loan from his parents. He buys a DSLR camera, lighting rig, and UV counterfeit-detection lights ($2,200 inc. GST), prepays a 12-month Shopify plan ($660 inc. GST), and buys his first bulk lot of sneakers and hoodies on 30-day credit ($6,600 inc. GST).',
  },
  {
    month: 2,
    quarter: 1,
    calendarLabel: 'Aug 2026',
    title: 'The First Drop, Shipping Supplies & Early Payment Discount',
    story:
      'Matthew buys shipping boxes, bubble wrap, and tamper-evident tags ($330 inc. GST). His first online drop sells 12 pairs of sneakers and 6 hoodies for $5,500 gross (inc. $500 GST); Stripe deducts a 2% gateway fee ($110 inc. $10 GST) and deposits $5,390. Those items cost $2,900 from inventory. Matthew pays his wholesaler early and earns a $150 prompt-payment discount.',
  },
  {
    month: 3,
    quarter: 1,
    calendarLabel: 'Sep 2026',
    title: 'Importing Grail Pieces & First Quarter Adjustments',
    story:
      'Matthew imports rare Japanese streetwear tees ($3,000 AUD goods + $300 international DHL freight = $3,300 capitalized Landed Cost, plus $330 Australian Import GST). At quarter-end, he records 3 months of equipment depreciation ($125), amortizes 3 months of Shopify ($150), makes his quarterly loan repayment ($600 principal + $100 interest), and lodges his Q1 BAS for a $400 GST refund.',
  },
  {
    month: 4,
    quarter: 2,
    calendarLabel: 'Oct 2026',
    title: 'Hiccup #1 — Counterfeit Trap & Box Damage',
    story:
      'Matthew buys rare sneakers off a private seller for $800 cash (no GST) only to discover under UV light that they are worthless fakes—requiring a total write-off. Days later, a garage leak damages three Nike boxes, reducing their resale value by $250 (written down under Lower of Cost or Net Realizable Value).',
  },
  {
    month: 5,
    quarter: 2,
    calendarLabel: 'Nov 2026',
    title: 'Paid Advertising, Viral Drop & Owner’s Drawings',
    story:
      'Matthew spends $1,100 (inc. $100 GST) on Instagram and TikTok ads. A reel goes viral, driving $9,900 gross sales (inc. $900 GST), $198 (inc. $18 GST) in Stripe fees, and $4,600 in COGS. Matthew transfers $1,500 to his personal bank account as Owner’s Drawings (reducing Equity, not Profit).',
  },
  {
    month: 6,
    quarter: 2,
    calendarLabel: 'Dec 2026',
    title: 'Sneaker Convention Booth & Consignment Sales',
    story:
      'Matthew rents a booth at Sneakerland ($550 inc. $50 GST) and withdraws a $500 cash float. At the event, he sells a collector\'s Off-White Jordans on 20% consignment for $3,300 (keeping $600 commission + $60 GST, and recording $2,640 as Consignor Payable liability). He pays out the consignor and re-banks his $500 float.',
  },
  {
    month: 7,
    quarter: 3,
    calendarLabel: 'Jan 2027',
    title: 'Hiccup #2 — B2B Wardrobe Invoice & Bad Debt',
    story:
      'A music video production company buys $2,200 (inc. $200 GST) of vintage hoodies on a 14-day invoice (COGS: $1,050), then goes bankrupt without paying—forcing a Bad Debt write-off. Separately, an online buyer wins a $330 (inc. $30 GST) credit card chargeback because signature-on-delivery wasn\'t enabled.',
  },
  {
    month: 8,
    quarter: 3,
    calendarLabel: 'Feb 2027',
    title: 'VIP Pre-Orders & Heavy Restocking',
    story:
      'Customers pay $4,400 (inc. $400 GST) upfront for a VIP sneaker pre-order—recorded as Unearned Pre-Order Revenue (Liability) until delivery. Matthew buys $7,700 (inc. $700 GST) of stock, then ships the pre-orders (COGS: $2,400), converting the liability into Sales Revenue.',
  },
  {
    month: 9,
    quarter: 3,
    calendarLabel: 'Mar 2027',
    title: 'Growth Milestone — Hiring First Staff Member!',
    story:
      'Overwhelmed by weekly drops and filming, Matthew hires Chloe as a permanent part-time Operations & Content Assistant. He pays for mandatory Workers\' Comp insurance ($660 inc. $60 GST), runs Chloe\'s first payroll ($1,600 gross wages, $240 PAYG tax withheld, $184 Superannuation at 11.5%), accrues $120 in Annual Leave entitlement, and remits the PAYG and Super liabilities.',
  },
  {
    month: 10,
    quarter: 4,
    calendarLabel: 'Apr 2027',
    title: 'Equipment Upgrade, Asset Disposal Loss & Trademark',
    story:
      'Matthew sells his starter camera setup (cost $1,000, accumulated depreciation $250, book value $750) for $550 (inc. $50 GST)—recording a $250 Loss on Disposal. He buys a pro 360° product spinner and lighting rig ($2,750 inc. $250 GST) and registers the "Mazo Resells" trademark ($1,650 inc. $150 GST) as an Intangible Asset.',
  },
  {
    month: 11,
    quarter: 4,
    calendarLabel: 'May 2027',
    title: 'Signing the Lease for the First Retail Store!',
    story:
      'Bedroom shelves are bursting, so Matthew leases a retail sneaker boutique—paying a $4,500 refundable security bond (Asset, no GST) and $3,300 first month\'s rent (inc. $300 GST). He takes out a $15,000 fit-out loan and pays contractors $16,500 (inc. $1,500 GST) to install custom acrylic sneaker walls and glass display counters (Leasehold Improvements).',
  },
  {
    month: 12,
    quarter: 4,
    calendarLabel: 'Jun 2027',
    title: 'Grand Store Opening & Year-End Closing',
    story:
      'Mazo Resells opens its flagship boutique! Matthew runs a $1,650 (inc. $150 GST) local launch campaign and puts $600 in the retail cash register float. Grand opening week brings in $13,200 gross (inc. $1,200 GST)—$3,300 cash and $9,900 EFTPOS (less $165 inc. $15 GST terminal fees), against $6,200 COGS. Matthew promotes Chloe and hires a casual retail assistant (Liam) for a $3,200 payroll run, then closes Year 1 nominal accounts into Retained Earnings.',
  },
];

export const MAZO_STEPS = [
  // Month 1
  {
    id: '1.1',
    month: 1,
    quarter: 1,
    entryDate: '2026-07-01',
    title: "Owner's Capital Injection",
    description: "Owner's Capital Injection — Matthew invests personal savings",
    concept:
      "Investing your own savings is NOT business income—you didn't sell anything to a customer. Value flows from Owner's Capital (Credit, increasing Equity) into Cash at Bank (Debit, increasing Assets).",
    lines: [
      { code: '1000', side: 'debit', amountCents: 1000000 },
      { code: '3000', side: 'credit', amountCents: 1000000 },
    ],
  },
  {
    id: '1.2',
    month: 1,
    quarter: 1,
    entryDate: '2026-07-03',
    title: 'Startup Loan',
    description: 'Startup loan received from parents',
    concept:
      'Borrowed money increases Cash at Bank (Debit), but creates an obligation to pay it back—a Liability (Credit to Loan Payable - Startup Loan). Neither cash injection nor loans touch Profit & Loss.',
    lines: [
      { code: '1000', side: 'debit', amountCents: 800000 },
      { code: '2500', side: 'credit', amountCents: 800000 },
    ],
  },
  {
    id: '1.3',
    month: 1,
    quarter: 1,
    entryDate: '2026-07-05',
    title: 'Studio & Authentication Equipment',
    description: 'DSLR camera, lighting rig, and UV authentication lights (inc. GST)',
    concept:
      'Long-lived gear is capitalized as an Asset (Store & Studio Equipment, $2,000 ex-GST) rather than expensed on Day 1. The $200 GST paid is tracked in GST Paid (Clearing) so Matthew can claim it back on his BAS.',
    lines: [
      { code: '1500', side: 'debit', amountCents: 200000 },
      { code: '2210', side: 'debit', amountCents: 20000 },
      { code: '1000', side: 'credit', amountCents: 220000 },
    ],
  },
  {
    id: '1.4',
    month: 1,
    quarter: 1,
    entryDate: '2026-07-07',
    title: 'Prepaid 12-Month Shopify Plan',
    description: 'Prepaid annual Shopify subscription (inc. GST)',
    concept:
      'Because this payment covers 12 future months, accrual accounting records the $600 ex-GST as a Prepaid Subscriptions Asset first. Matthew will expense $50/month ($150/quarter) as he uses it.',
    lines: [
      { code: '1300', side: 'debit', amountCents: 60000 },
      { code: '2210', side: 'debit', amountCents: 6000 },
      { code: '1000', side: 'credit', amountCents: 66000 },
    ],
  },
  {
    id: '1.5',
    month: 1,
    quarter: 1,
    entryDate: '2026-07-10',
    title: 'First Bulk Inventory Purchase (On Credit)',
    description: 'Bulk lot of sneakers & hoodies on 30-day supplier credit (inc. GST)',
    concept:
      'Unsold sneakers sit on the Balance Sheet as Merchandise Inventory (Asset)—not an expense until sold. Buying on 30-day terms credits Accounts Payable (Liability) instead of Cash.',
    lines: [
      { code: '1200', side: 'debit', amountCents: 600000 },
      { code: '2210', side: 'debit', amountCents: 60000 },
      { code: '2000', side: 'credit', amountCents: 660000 },
    ],
  },

  // Month 2
  {
    id: '2.1',
    month: 2,
    quarter: 1,
    entryDate: '2026-08-02',
    title: 'Packaging & Shipping Consumables',
    description: 'Shipping boxes, bubble wrap, and tamper-evident tags (inc. GST)',
    concept:
      'Low-cost consumables used up right away are expensed immediately (Debit Packaging & Shipping Expense $300 + Debit GST Paid $30, Credit Cash at Bank $330).',
    lines: [
      { code: '5100', side: 'debit', amountCents: 30000 },
      { code: '2210', side: 'debit', amountCents: 3000 },
      { code: '1000', side: 'credit', amountCents: 33000 },
    ],
  },
  {
    id: '2.2',
    month: 2,
    quarter: 1,
    entryDate: '2026-08-12',
    title: 'First Online Drop Sales',
    description: 'First online drop — 12 sneakers & 6 hoodies via Stripe (inc. GST)',
    concept:
      'Always record GROSS revenue ($5,000) and Stripe fees ($100) separately—never net them together! GST Collected ($500) is a Liability held for the ATO, while GST on Stripe\'s fee ($10) is a GST Paid credit.',
    lines: [
      { code: '1000', side: 'debit', amountCents: 539000 },
      { code: '5150', side: 'debit', amountCents: 10000 },
      { code: '2210', side: 'debit', amountCents: 1000 },
      { code: '4000', side: 'credit', amountCents: 500000 },
      { code: '2200', side: 'credit', amountCents: 50000 },
    ],
  },
  {
    id: '2.3',
    month: 2,
    quarter: 1,
    entryDate: '2026-08-12',
    title: 'Cost of Goods Sold (Specific ID)',
    description: 'COGS for first online drop (12 sneakers & 6 hoodies)',
    concept:
      'The Matching Principle: the exact moment sneakers leave the shelf, move their cost ($2,900) out of Merchandise Inventory (Credit) and into Cost of Goods Sold (Debit) to reveal true Gross Profit.',
    lines: [
      { code: '5000', side: 'debit', amountCents: 290000 },
      { code: '1200', side: 'credit', amountCents: 290000 },
    ],
  },
  {
    id: '2.4',
    month: 2,
    quarter: 1,
    entryDate: '2026-08-20',
    title: 'Settling Wholesaler Invoice + Discount',
    description: 'Early settlement of wholesaler bill with $150 prompt-payment discount',
    concept:
      'Paying off the full $6,600 Accounts Payable (Debit) with only $6,450 Cash (Credit) leaves a $150 gain—credited to Purchase Discounts Received.',
    lines: [
      { code: '2000', side: 'debit', amountCents: 660000 },
      { code: '1000', side: 'credit', amountCents: 645000 },
      { code: '4200', side: 'credit', amountCents: 15000 },
    ],
  },

  // Month 3
  {
    id: '3.1',
    month: 3,
    quarter: 1,
    entryDate: '2026-09-08',
    title: 'International Import (Landed Cost + Import GST)',
    description: 'Japanese streetwear tees ($3,000) + DHL freight ($300) + Import GST',
    concept:
      'Under AASB 102 / GAAP, inbound freight required to get stock to your door is capitalized into Merchandise Inventory ("Landed Cost" = $3,300), not expensed immediately.',
    lines: [
      { code: '1200', side: 'debit', amountCents: 330000 },
      { code: '2210', side: 'debit', amountCents: 33000 },
      { code: '1000', side: 'credit', amountCents: 363000 },
    ],
  },
  {
    id: '3.2',
    month: 3,
    quarter: 1,
    entryDate: '2026-09-30',
    title: 'Q1 Equipment Depreciation',
    description: 'Q1 depreciation on studio & authentication equipment (3 months)',
    concept:
      'Depreciation spreads the cost of equipment over its useful life without touching Cash. Credit the Contra-Asset "Accumulated Depreciation - Equipment" so original cost ($2,000) stays visible.',
    lines: [
      { code: '5600', side: 'debit', amountCents: 12500 },
      { code: '1590', side: 'credit', amountCents: 12500 },
    ],
  },
  {
    id: '3.3',
    month: 3,
    quarter: 1,
    entryDate: '2026-09-30',
    title: 'Amortize 3 Months Prepaid Shopify',
    description: 'Q1 adjusting entry — recognize 3 months of prepaid Shopify plan',
    concept:
      'Three months of the 12-month Shopify plan have now been consumed. Move $150 from Prepaid Subscriptions (Credit) into Software & Subscriptions Expense (Debit).',
    lines: [
      { code: '5300', side: 'debit', amountCents: 15000 },
      { code: '1300', side: 'credit', amountCents: 15000 },
    ],
  },
  {
    id: '3.4',
    month: 3,
    quarter: 1,
    entryDate: '2026-09-30',
    title: 'Quarterly Loan Payment',
    description: 'Q1 startup loan repayment ($600 principal + $100 interest)',
    concept:
      'Loan repayments always split into two parts: Principal ($600) reduces Loan Payable on the Balance Sheet, while only Interest ($100) is an expense on the Income Statement.',
    lines: [
      { code: '2500', side: 'debit', amountCents: 60000 },
      { code: '5800', side: 'debit', amountCents: 10000 },
      { code: '1000', side: 'credit', amountCents: 70000 },
    ],
  },
  {
    id: '3.5',
    month: 3,
    quarter: 1,
    entryDate: '2026-09-30',
    title: 'Q1 BAS / GST Refund',
    description: 'Q1 BAS settlement — $400 net GST refund received from ATO',
    concept:
      'At quarter-end, Matthew clears $500 of GST Collected (Debit) against $900 of GST Paid (Credit). Because he paid more GST than he collected, the ATO refunds the $400 difference straight into Cash at Bank (Debit).',
    lines: [
      { code: '2200', side: 'debit', amountCents: 50000 },
      { code: '1000', side: 'debit', amountCents: 40000 },
      { code: '2210', side: 'credit', amountCents: 90000 },
    ],
  },

  // Month 4
  {
    id: '4.1',
    month: 4,
    quarter: 2,
    entryDate: '2026-10-05',
    title: 'Buying Inventory from Private Seller',
    description: 'Cash purchase of rare sneakers from private seller (no GST)',
    concept:
      'Private individuals are not GST-registered, so there is no GST Paid line—the full $800 goes into Merchandise Inventory (Debit) from Cash at Bank (Credit).',
    lines: [
      { code: '1200', side: 'debit', amountCents: 80000 },
      { code: '1000', side: 'credit', amountCents: 80000 },
    ],
  },
  {
    id: '4.2',
    month: 4,
    quarter: 2,
    entryDate: '2026-10-06',
    title: 'Writing Off Counterfeit Stock',
    description: 'Total write-off of counterfeit sneakers detected under UV light',
    concept:
      'Fake sneakers cannot legally be sold and have $0 value. Keeping them in Inventory would overstate Assets, so Matthew writes them off immediately to Inventory Loss / Fraud Expense (Debit).',
    lines: [
      { code: '5050', side: 'debit', amountCents: 80000 },
      { code: '1200', side: 'credit', amountCents: 80000 },
    ],
  },
  {
    id: '4.3',
    month: 4,
    quarter: 2,
    entryDate: '2026-10-14',
    title: 'Box Damage Write-Down',
    description: 'LCNRV write-down for 3 water-damaged Nike sneaker boxes',
    concept:
      'Under Lower of Cost or Net Realizable Value (LCNRV), if damaged packaging cuts resale value by $250, you must reduce Merchandise Inventory (Credit) and recognize Inventory Write-Down Expense (Debit) now.',
    lines: [
      { code: '5060', side: 'debit', amountCents: 25000 },
      { code: '1200', side: 'credit', amountCents: 25000 },
    ],
  },

  // Month 5
  {
    id: '5.1',
    month: 5,
    quarter: 2,
    entryDate: '2026-11-04',
    title: 'Instagram & TikTok Paid Ads',
    description: 'Paid social media ad campaign (inc. GST)',
    concept:
      'Advertising is expensed as incurred ($1,000 ex-GST) because you cannot guarantee future sales from an ad spend, with $100 GST Paid claimable on the next BAS.',
    lines: [
      { code: '5200', side: 'debit', amountCents: 100000 },
      { code: '2210', side: 'debit', amountCents: 10000 },
      { code: '1000', side: 'credit', amountCents: 110000 },
    ],
  },
  {
    id: '5.2',
    month: 5,
    quarter: 2,
    entryDate: '2026-11-18',
    title: 'Viral Drop Revenue',
    description: 'Viral drop online sales via Stripe ($9,900 gross inc. GST)',
    concept:
      'Again, record gross Sales Revenue ($9,000) and GST Collected ($900) separately from Stripe\'s $180 fee (+ $18 GST), with $9,702 net cash hitting the bank.',
    lines: [
      { code: '1000', side: 'debit', amountCents: 970200 },
      { code: '5150', side: 'debit', amountCents: 18000 },
      { code: '2210', side: 'debit', amountCents: 1800 },
      { code: '4000', side: 'credit', amountCents: 900000 },
      { code: '2200', side: 'credit', amountCents: 90000 },
    ],
  },
  {
    id: '5.3',
    month: 5,
    quarter: 2,
    entryDate: '2026-11-18',
    title: 'Viral Drop COGS',
    description: 'Cost of Goods Sold for viral drop',
    concept:
      'Transferring $4,600 from Merchandise Inventory to COGS matches the stock cost directly against the $9,000 viral drop revenue ($4,400 Gross Profit on the drop!).',
    lines: [
      { code: '5000', side: 'debit', amountCents: 460000 },
      { code: '1200', side: 'credit', amountCents: 460000 },
    ],
  },
  {
    id: '5.4',
    month: 5,
    quarter: 2,
    entryDate: '2026-11-25',
    title: "Owner's Drawings",
    description: "Owner's personal cash withdrawal (Drawings)",
    concept:
      "Sole traders taking money for personal spending do NOT record a wage expense. Debit Owner's Drawings (Contra-Equity)—it reduces Cash and Equity without lowering business Net Profit.",
    lines: [
      { code: '3100', side: 'debit', amountCents: 150000 },
      { code: '1000', side: 'credit', amountCents: 150000 },
    ],
  },

  // Month 6
  {
    id: '6.1',
    month: 6,
    quarter: 2,
    entryDate: '2026-12-03',
    title: 'Convention Booth Fee',
    description: 'Sneakerland convention exhibitor booth rental (inc. GST)',
    concept:
      'Event fees are operating expenses incurred in the month of the convention ($500 ex-GST + $50 GST Paid).',
    lines: [
      { code: '5250', side: 'debit', amountCents: 50000 },
      { code: '2210', side: 'debit', amountCents: 5000 },
      { code: '1000', side: 'credit', amountCents: 55000 },
    ],
  },
  {
    id: '6.2',
    month: 6,
    quarter: 2,
    entryDate: '2026-12-05',
    title: 'Event Cash Float',
    description: 'Withdrew $500 cash float for Sneakerland convention',
    concept:
      'Moving cash from the bank to a cash box is an Asset-to-Asset transfer (Debit Cash on Hand - Float, Credit Cash at Bank). Total Cash doesn\'t change!',
    lines: [
      { code: '1010', side: 'debit', amountCents: 50000 },
      { code: '1000', side: 'credit', amountCents: 50000 },
    ],
  },
  {
    id: '6.3',
    month: 6,
    quarter: 2,
    entryDate: '2026-12-06',
    title: 'Consignment Sale (Agency Accounting)',
    description: 'Sold collector Off-White Jordans on 20% consignment ($3,300)',
    concept:
      'Mazo Resells never owned these sneakers—Matthew is an agent! Only his $600 commission (+ $60 GST) is Revenue; the $2,640 belonging to the collector is credited to Consignor Payable (Liability).',
    lines: [
      { code: '1000', side: 'debit', amountCents: 330000 },
      { code: '4100', side: 'credit', amountCents: 60000 },
      { code: '2200', side: 'credit', amountCents: 6000 },
      { code: '2050', side: 'credit', amountCents: 264000 },
    ],
  },
  {
    id: '6.4',
    month: 6,
    quarter: 2,
    entryDate: '2026-12-08',
    title: 'Paying Out the Consignor',
    description: 'Transferred consignment proceeds to sneaker collector',
    concept:
      'Paying the collector clears the Consignor Payable liability (Debit $2,640) and reduces Cash at Bank (Credit $2,640), with zero impact on Profit & Loss.',
    lines: [
      { code: '2050', side: 'debit', amountCents: 264000 },
      { code: '1000', side: 'credit', amountCents: 264000 },
    ],
  },
  {
    id: '6.5',
    month: 6,
    quarter: 2,
    entryDate: '2026-12-09',
    title: 'Returning Float to Bank',
    description: 'Re-deposited $500 convention cash float into bank account',
    concept:
      'Reversing the float transfer brings Cash on Hand (Float) back to $0.00 and restores $500 to Cash at Bank.',
    lines: [
      { code: '1000', side: 'debit', amountCents: 50000 },
      { code: '1010', side: 'credit', amountCents: 50000 },
    ],
  },

  // Month 7
  {
    id: '7.1',
    month: 7,
    quarter: 3,
    entryDate: '2027-01-05',
    title: 'B2B Wardrobe Sale on Invoice',
    description: 'Vintage hoodies sold on 14-day invoice to production company (inc. GST)',
    concept:
      'Under accrual accounting, revenue is earned when goods are delivered—even before cash arrives! Debit Accounts Receivable (Asset) for the $2,200 owed.',
    lines: [
      { code: '1150', side: 'debit', amountCents: 220000 },
      { code: '4000', side: 'credit', amountCents: 200000 },
      { code: '2200', side: 'credit', amountCents: 20000 },
    ],
  },
  {
    id: '7.2',
    month: 7,
    quarter: 3,
    entryDate: '2027-01-05',
    title: 'B2B COGS',
    description: 'Cost of Goods Sold for B2B vintage hoodie order',
    concept:
      'Just like online sales, the $1,050 cost of the delivered hoodies moves from Merchandise Inventory (Credit) to Cost of Goods Sold (Debit).',
    lines: [
      { code: '5000', side: 'debit', amountCents: 105000 },
      { code: '1200', side: 'credit', amountCents: 105000 },
    ],
  },
  {
    id: '7.3',
    month: 7,
    quarter: 3,
    entryDate: '2027-01-24',
    title: 'Writing Off Bankrupt Client (Bad Debt)',
    description: 'Bad debt write-off for insolvent production company invoice',
    concept:
      'When a customer goes bankrupt and won\'t pay, remove the uncollectible $2,200 from Accounts Receivable (Credit), recognize $2,000 Bad Debt Expense (Debit), and reverse the $200 GST Collected (Debit) so Matthew doesn\'t owe tax on money he never received.',
    lines: [
      { code: '5700', side: 'debit', amountCents: 200000 },
      { code: '2200', side: 'debit', amountCents: 20000 },
      { code: '1150', side: 'credit', amountCents: 220000 },
    ],
  },
  {
    id: '7.4',
    month: 7,
    quarter: 3,
    entryDate: '2027-01-28',
    title: 'Lost Credit Card Chargeback',
    description: 'Lost buyer chargeback dispute ($330 inc. GST)',
    concept:
      'Rather than erasing the original sale, debit the Contra-Revenue account "Sales Returns & Chargebacks" ($300) + reverse $30 GST Collected so management can track chargeback rates.',
    lines: [
      { code: '4900', side: 'debit', amountCents: 30000 },
      { code: '2200', side: 'debit', amountCents: 3000 },
      { code: '1000', side: 'credit', amountCents: 33000 },
    ],
  },

  // Month 8
  {
    id: '8.1',
    month: 8,
    quarter: 3,
    entryDate: '2027-02-04',
    title: 'Collecting Pre-Order Deposits',
    description: 'VIP sneaker pre-order upfront deposits ($4,400 inc. GST)',
    concept:
      'Cash arrived, but the sneakers haven\'t been delivered yet! Credit Unearned Pre-Order Revenue (Liability)—Matthew owes customers either the shoes or their money back.',
    lines: [
      { code: '1000', side: 'debit', amountCents: 440000 },
      { code: '2100', side: 'credit', amountCents: 400000 },
      { code: '2200', side: 'credit', amountCents: 40000 },
    ],
  },
  {
    id: '8.2',
    month: 8,
    quarter: 3,
    entryDate: '2027-02-10',
    title: 'Cash Inventory Restock',
    description: 'Cash restock of sneakers & streetwear ($7,700 inc. GST)',
    concept:
      'Buying $7,000 ex-GST of fresh stock shifts Cash (Credit) into Merchandise Inventory (Debit) + $700 GST Paid.',
    lines: [
      { code: '1200', side: 'debit', amountCents: 700000 },
      { code: '2210', side: 'debit', amountCents: 70000 },
      { code: '1000', side: 'credit', amountCents: 770000 },
    ],
  },
  {
    id: '8.3',
    month: 8,
    quarter: 3,
    entryDate: '2027-02-20',
    title: 'Fulfilling Pre-Orders (Revenue Recognition)',
    description: 'Shipped VIP pre-orders — converting Unearned Revenue to Sales Revenue',
    concept:
      'Once the shoes ship, the obligation is fulfilled! Debit Unearned Pre-Order Revenue (clearing the Liability) and Credit Sales Revenue ($4,000). Notice zero cash moved today.',
    lines: [
      { code: '2100', side: 'debit', amountCents: 400000 },
      { code: '4000', side: 'credit', amountCents: 400000 },
    ],
  },
  {
    id: '8.4',
    month: 8,
    quarter: 3,
    entryDate: '2027-02-20',
    title: 'Fulfilling Pre-Orders (COGS)',
    description: 'Cost of Goods Sold for fulfilled VIP pre-orders',
    concept:
      'Match the $2,400 inventory cost against the newly recognized $4,000 pre-order sales revenue.',
    lines: [
      { code: '5000', side: 'debit', amountCents: 240000 },
      { code: '1200', side: 'credit', amountCents: 240000 },
    ],
  },

  // Month 9
  {
    id: '9.1',
    month: 9,
    quarter: 3,
    entryDate: '2027-03-01',
    title: "Workers' Compensation Insurance",
    description: "Mandatory Workers' Comp insurance policy for hiring staff (inc. GST)",
    concept:
      "Hiring employees in Australia requires Workers' Comp coverage ($600 ex-GST expense + $60 GST Paid).",
    lines: [
      { code: '5430', side: 'debit', amountCents: 60000 },
      { code: '2210', side: 'debit', amountCents: 6000 },
      { code: '1000', side: 'credit', amountCents: 66000 },
    ],
  },
  {
    id: '9.2',
    month: 9,
    quarter: 3,
    entryDate: '2027-03-15',
    title: 'First Payroll Run',
    description: 'First payroll for Chloe ($1,600 gross, $240 PAYG, $184 Super at 11.5%)',
    concept:
      'Payroll splits into Gross Wages ($1,600) + Employer Super ($184) as Expenses. Chloe receives $1,360 net Cash, while $240 PAYG tax and $184 Super sit in Payable Liabilities until remitted.',
    lines: [
      { code: '5400', side: 'debit', amountCents: 160000 },
      { code: '5410', side: 'debit', amountCents: 18400 },
      { code: '1000', side: 'credit', amountCents: 136000 },
      { code: '2300', side: 'credit', amountCents: 24000 },
      { code: '2310', side: 'credit', amountCents: 18400 },
    ],
  },
  {
    id: '9.3',
    month: 9,
    quarter: 3,
    entryDate: '2027-03-31',
    title: 'Accruing Employee Annual Leave',
    description: 'Monthly accrual of permanent part-time annual leave entitlement',
    concept:
      'Permanent staff earn paid leave every shift they work. Accruing Annual Leave Expense ($120) and Provision for Annual Leave (Liability) prevents a surprise cash hit when Chloe takes a holiday.',
    lines: [
      { code: '5420', side: 'debit', amountCents: 12000 },
      { code: '2320', side: 'credit', amountCents: 12000 },
    ],
  },
  {
    id: '9.4',
    month: 9,
    quarter: 3,
    entryDate: '2027-03-31',
    title: 'Remitting PAYG & Superannuation',
    description: 'Remitted PAYG withholding to ATO and Superannuation to super fund',
    concept:
      'Paying the ATO and Chloe\'s super fund clears both Payable Liabilities (Debits) from Cash at Bank (Credit)—the expense was already recorded on payday!',
    lines: [
      { code: '2300', side: 'debit', amountCents: 24000 },
      { code: '2310', side: 'debit', amountCents: 18400 },
      { code: '1000', side: 'credit', amountCents: 42400 },
    ],
  },

  // Month 10
  {
    id: '10.1',
    month: 10,
    quarter: 4,
    entryDate: '2027-04-06',
    title: 'Selling Starter Camera at a Loss',
    description: 'Disposed of starter camera setup ($1,000 cost, $250 accum. depr.) for $550 inc. GST',
    concept:
      'Book Value was $750 ($1,000 cost − $250 accumulated depreciation), but Matthew sold it for $500 ex-GST (+ $50 GST Collected). Removing both the Asset and its Accumulated Depreciation reveals the $250 Loss on Disposal.',
    lines: [
      { code: '1000', side: 'debit', amountCents: 55000 },
      { code: '1590', side: 'debit', amountCents: 25000 },
      { code: '5900', side: 'debit', amountCents: 25000 },
      { code: '1500', side: 'credit', amountCents: 100000 },
      { code: '2200', side: 'credit', amountCents: 5000 },
    ],
  },
  {
    id: '10.2',
    month: 10,
    quarter: 4,
    entryDate: '2027-04-08',
    title: 'Purchasing Pro 360° Studio Rig',
    description: 'Purchased pro 360° product spinner & studio lighting rig (inc. GST)',
    concept:
      'Capitalize the new $2,500 ex-GST studio rig into Store & Studio Equipment (Asset) + $250 GST Paid.',
    lines: [
      { code: '1500', side: 'debit', amountCents: 250000 },
      { code: '2210', side: 'debit', amountCents: 25000 },
      { code: '1000', side: 'credit', amountCents: 275000 },
    ],
  },
  {
    id: '10.3',
    month: 10,
    quarter: 4,
    entryDate: '2027-04-15',
    title: 'Registering Business Trademark',
    description: 'IP Australia trademark registration for "Mazo Resells" (inc. GST)',
    concept:
      'A registered brand trademark provides multi-year legal protection, so it is recorded on the Balance Sheet as an Intangible Asset ($1,500 ex-GST) rather than an immediate expense.',
    lines: [
      { code: '1600', side: 'debit', amountCents: 150000 },
      { code: '2210', side: 'debit', amountCents: 15000 },
      { code: '1000', side: 'credit', amountCents: 165000 },
    ],
  },

  // Month 11
  {
    id: '11.1',
    month: 11,
    quarter: 4,
    entryDate: '2027-05-01',
    title: 'Retail Lease Security Bond & First Month Rent',
    description: 'Refundable $4,500 retail bond (no GST) + first month rent ($3,300 inc. GST)',
    concept:
      'A refundable security bond is NOT an expense—you get it back when the lease ends, so it is an Asset (Rental Security Bond, no GST). Only the $3,000 ex-GST monthly rent hits Store Rent Expense.',
    lines: [
      { code: '1400', side: 'debit', amountCents: 450000 },
      { code: '5500', side: 'debit', amountCents: 300000 },
      { code: '2210', side: 'debit', amountCents: 30000 },
      { code: '1000', side: 'credit', amountCents: 780000 },
    ],
  },
  {
    id: '11.2',
    month: 11,
    quarter: 4,
    entryDate: '2027-05-05',
    title: 'Store Fit-Out Loan',
    description: 'Business loan drawn to fund retail boutique fit-out',
    concept:
      'Financing the store build-out increases Cash at Bank (Debit $15,000) and creates a long-term Liability (Credit Loan Payable - Store Fit-Out $15,000).',
    lines: [
      { code: '1000', side: 'debit', amountCents: 1500000 },
      { code: '2510', side: 'credit', amountCents: 1500000 },
    ],
  },
  {
    id: '11.3',
    month: 11,
    quarter: 4,
    entryDate: '2027-05-15',
    title: 'Leasehold Improvements (Shop Fit-Out)',
    description: 'Custom acrylic sneaker walls & glass display counters (inc. GST)',
    concept:
      'Permanent fixtures built into a leased store are capitalized as Leasehold Improvements ($15,000 Asset) and depreciated over the lease term—not expensed all in one month!',
    lines: [
      { code: '1550', side: 'debit', amountCents: 1500000 },
      { code: '2210', side: 'debit', amountCents: 150000 },
      { code: '1000', side: 'credit', amountCents: 1650000 },
    ],
  },

  // Month 12
  {
    id: '12.1',
    month: 12,
    quarter: 4,
    entryDate: '2027-06-02',
    title: 'Grand Opening Marketing Blitz',
    description: 'Flagship boutique launch advertising campaign (inc. GST)',
    concept:
      'Local launch ads are expensed immediately ($1,500 Advertising & Marketing Expense + $150 GST Paid).',
    lines: [
      { code: '5200', side: 'debit', amountCents: 150000 },
      { code: '2210', side: 'debit', amountCents: 15000 },
      { code: '1000', side: 'credit', amountCents: 165000 },
    ],
  },
  {
    id: '12.2',
    month: 12,
    quarter: 4,
    entryDate: '2027-06-05',
    title: 'Retail Register Cash Float',
    description: 'Cash register opening float for flagship store',
    concept:
      'Funding the retail till moves $600 from Cash at Bank (Credit) into Cash on Hand - Float (Debit).',
    lines: [
      { code: '1010', side: 'debit', amountCents: 60000 },
      { code: '1000', side: 'credit', amountCents: 60000 },
    ],
  },
  {
    id: '12.3',
    month: 12,
    quarter: 4,
    entryDate: '2027-06-14',
    title: 'Grand Opening Week Sales (Cash + EFTPOS)',
    description: 'Grand opening week sales — $3,300 cash + $9,900 EFTPOS less terminal fees (inc. GST)',
    concept:
      'A real retail week blends cash till receipts ($3,300), EFTPOS bank deposits ($9,735 net of $150 fee + $15 GST), gross Sales Revenue ($12,000), and GST Collected ($1,200)—all balanced to the cent!',
    lines: [
      { code: '1010', side: 'debit', amountCents: 330000 },
      { code: '1000', side: 'debit', amountCents: 973500 },
      { code: '5150', side: 'debit', amountCents: 15000 },
      { code: '2210', side: 'debit', amountCents: 1500 },
      { code: '4000', side: 'credit', amountCents: 1200000 },
      { code: '2200', side: 'credit', amountCents: 120000 },
    ],
  },
  {
    id: '12.4',
    month: 12,
    quarter: 4,
    entryDate: '2027-06-14',
    title: 'Grand Opening COGS',
    description: 'Cost of Goods Sold for grand opening week sales',
    concept:
      'Moving $6,200 out of Merchandise Inventory into Cost of Goods Sold reveals a strong $5,800 Gross Profit for opening week.',
    lines: [
      { code: '5000', side: 'debit', amountCents: 620000 },
      { code: '1200', side: 'credit', amountCents: 620000 },
    ],
  },
  {
    id: '12.5',
    month: 12,
    quarter: 4,
    entryDate: '2027-06-28',
    title: 'Expanded Retail Payroll (Chloe + Casual Liam)',
    description: 'June retail payroll ($3,200 gross, $480 PAYG, $368 Super at 11.5%)',
    concept:
      'With two staff on the books, payroll scales seamlessly: $3,200 Wages + $368 Super Expense, $2,720 net Cash paid, and $480 PAYG + $368 Super held in Liabilities.',
    lines: [
      { code: '5400', side: 'debit', amountCents: 320000 },
      { code: '5410', side: 'debit', amountCents: 36800 },
      { code: '1000', side: 'credit', amountCents: 272000 },
      { code: '2300', side: 'credit', amountCents: 48000 },
      { code: '2310', side: 'credit', amountCents: 36800 },
    ],
  },
  {
    id: '12.6',
    month: 12,
    quarter: 4,
    entryDate: '2027-06-30',
    isYearEndClose: true,
    title: 'Year-End Closing Summary',
    description: 'FY2026–27 Year-End Closing Entry — Mazo Resells (Year 1)',
    concept:
      'At 30 June, all temporary Income, Expense, and Owner\'s Drawings accounts reset to $0.00 and roll their net profit into Retained Earnings on the Balance Sheet—preparing Mazo Resells for Year 2!',
    lines: [],
  },
];

export const MAZO_QUIZZES = [
  {
    quarter: 1,
    afterMonth: 3,
    topic: 'GST & Capitalized Costs',
    badgeTitle: 'Q1 Mastered',
    question:
      'Why did Mazo Resells receive a $400 GST refund from the ATO at the end of Quarter 1 even though the business made a profit on its first sneaker drop?',
    options: [
      {
        key: 'A',
        text: 'Because startup businesses are exempt from paying GST in their first 3 months.',
      },
      {
        key: 'B',
        text: 'Because the GST Paid on heavy startup purchases (equipment, bulk inventory, and Japanese imports = $900) exceeded the GST Collected from customer sales ($500).',
      },
      {
        key: 'C',
        text: 'Because international DHL shipping fees are refunded by the government.',
      },
    ],
    correctKey: 'B',
    explanation:
      'GST is a pass-through tax. In Q1, Matthew collected $500 of GST from customers on behalf of the ATO, but paid $900 of GST to suppliers and customs—resulting in a net $400 tax credit refunded to his bank account.',
  },
  {
    quarter: 2,
    afterMonth: 6,
    topic: 'Debits, Credits & Agency Liabilities',
    badgeTitle: 'Q2 Mastered',
    question:
      'When Matthew sold the collector\'s Off-White Jordans on consignment for $3,300, why did he credit "Consignor Payable" ($2,640) instead of crediting "Sales Revenue" for the full $3,300?',
    options: [
      {
        key: 'A',
        text: 'Because Mazo Resells never owned the sneakers—Matthew was acting as an agent, so only his $600 commission is true revenue, while the $2,640 owed to the collector is a Liability.',
      },
      {
        key: 'B',
        text: 'Because consignment sales are tax-free and cannot be recorded as revenue.',
      },
      {
        key: 'C',
        text: 'Because liabilities increase with a Debit and decrease with a Credit.',
      },
    ],
    correctKey: 'A',
    explanation:
      'Recording the full $3,300 as revenue would artificially inflate Mazo Resells\' sales. Because the money belongs to the collector until paid out, crediting a Liability account ("Consignor Payable") accurately reflects what the business owes.',
  },
  {
    quarter: 3,
    afterMonth: 9,
    topic: 'Accrual Accounting & Payroll Liabilities',
    badgeTitle: 'Q3 Mastered',
    question:
      'In Month 8, customers paid $4,400 cash upfront for VIP pre-order sneakers. Why couldn\'t Matthew count that $4,000 (ex-GST) as Sales Revenue on the day the cash hit his bank account?',
    options: [
      {
        key: 'A',
        text: 'Under accrual accounting, revenue is only earned when goods are actually delivered—until then, the business owes the customer either the shoes or a refund (Unearned Revenue Liability).',
      },
      {
        key: 'B',
        text: 'Because cash deposits under $5,000 are recorded as Owner\'s Equity.',
      },
      {
        key: 'C',
        text: 'Because Stripe holds pre-order funds in escrow until the end of the financial year.',
      },
    ],
    correctKey: 'A',
    explanation:
      'Cash timing and revenue recognition are separate. Taking upfront cash creates an obligation (Liability) on the Balance Sheet, which only converts into Income Statement revenue once Matthew ships the sneakers.',
  },
  {
    quarter: 4,
    afterMonth: 12,
    topic: 'Profit vs. Cash Flow',
    badgeTitle: 'Q4 Mastered',
    question:
      'At the end of Year 1, Mazo Resells is profitable on its Income Statement, yet Matthew\'s Cash at Bank balance is noticeably lower than his Net Profit. Which combination of Year 1 transactions explains why Profit does NOT equal Cash?',
    options: [
      {
        key: 'A',
        text: 'Paying the $4,500 refundable retail lease bond, holding unsold sneaker inventory on shelves, repaying loan principal, and taking $1,500 in Owner\'s Drawings—none of which are expenses on the Profit & Loss.',
      },
      {
        key: 'B',
        text: 'Because the bank automatically deducts income tax from every Stripe deposit.',
      },
      {
        key: 'C',
        text: 'Because depreciation expense reduces cash in the bank every quarter.',
      },
    ],
    correctKey: 'A',
    explanation:
      'This is the golden rule of business finance: Profit is an accounting measure; Cash is physical liquidity. Security bonds, unsold inventory, loan principal repayments, and Owner\'s Drawings all consume cash without reducing Net Profit, while non-cash expenses like depreciation reduce Profit without touching cash.',
  },
];
