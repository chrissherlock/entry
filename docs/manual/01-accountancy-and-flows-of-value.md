# Part I: Accountancy From Scratch & Flows of Value

*(Chapters 1–3 — Start here before recording your first transaction.)*

---

## Chapter 1: Why Every Business Keeps Books

Imagine you launch **Sam's Burger & Shake Van** at a weekend market. On Saturday you take in `AUD 1,200` in burger sales. You feel rich! You spend `AUD 900` on new sneakers and a better speaker system for the van.

Then Monday arrives:
- The bakery sends a bill for `AUD 350` worth of brioche buns you used on Saturday.
- The council sends a `AUD 200` stall permit bill.
- Your deep fryer breaks and you haven't set aside money to replace it.

Suddenly you have `AUD 300` left in the bank and `AUD 550` of unpaid bills. **You were busy, you made sales, and yet your business is broke.**

That is why every real business keeps books. Accountancy answers three survival questions at any moment:

1. **What do I own?** *(Cash, grill, van, stock in the fridge, money customers owe me)*
2. **What do I owe?** *(Unpaid bakery bills, credit card balance, loan from Dad, tax owed)*
3. **Did I actually make a profit — and where did the cash go?**

### The Golden Distinction: Profit Is NOT Cash

| Situation | Effect on Profit | Effect on Cash |
| --- | --- | --- |
| You put `AUD 500` of your own savings into the business bank account | `AUD 0` (you didn't earn it by selling burgers) | `+AUD 500` |
| You cater a school sports day for `AUD 600` and send an invoice (they'll pay next week) | `+AUD 600` (you earned it!) | `AUD 0` (not paid yet) |
| You buy a `AUD 1,200` commercial grill in cash | `AUD 0` today (you traded cash for a grill you still own!) | `-AUD 1,200` |
| You pay off `AUD 300` on your business credit card | `AUD 0` (you already recorded the expense when you swiped the card) | `-AUD 300` |

A simple bank balance or spreadsheet mixes all of those up. **Double-entry bookkeeping** separates them cleanly so you always know both your **true profit** and your **real cash**.

---

## Chapter 2: The Five Buckets & The Accounting Equation

Every dollar in a business lives in one of **five buckets** (account types):

1. **Assets (`1xxx`) — What the business OWNS:** Cash in the till, Checking Account, Savings, Accounts Receivable (money customers owe you), Burger Stock/Inventory, Grill & Equipment.
2. **Liabilities (`2xxx`) — What the business OWES to others:** Credit Card balance, Accounts Payable (unpaid supplier bills), Bank/Family Loans, Payroll Tax & Super Payable.
3. **Equity (`3xxx`) — What belongs to the OWNER:** The money you invested to start the business (`Owner's Equity`), plus all profits kept inside the business (`Retained Earnings`), minus any money you take out for yourself (`Owner Draws`).
4. **Income / Revenue (`4xxx`) — Value EARNED from customers:** Burger Sales, Shake Sales, Catering Income, Interest Earned.
5. **Expenses (`5xxx`) — Value CONSUMED to run the business:** Ingredients (Cost of Goods Sold), Packaging, Market Stall Rent, Electricity, Wages, Insurance.

### The Accounting Equation (The Unbreakable Scale)

Think of your business as a physical balance scale:

$$\text{Assets} = \text{Liabilities} + \text{Equity}$$

Everything the business **owns** (Assets) was paid for either by **borrowing** (Liabilities) or by the **owner** (Equity — either your starting cash or the profits your business earned).

And where do **Income** and **Expenses** fit? They are temporary scoreboards that measure your profit (`Net Income = Income − Expenses`) during the financial year. Profit increases Equity; losses decrease Equity:

$$\text{Assets} = \text{Liabilities} + \text{Equity} + (\text{Income} - \text{Expenses})$$

Look at the top of Entry's dashboard — those 4 cards (**Assets**, **Liabilities**, **Equity**, **Net Income**) are literally this exact equation live in front of you!

---

## Chapter 3: Double-Entry Bookkeeping as Flows of Value

Most people get scared off by the words **Debit** and **Credit** because they try to memorize rules like *"Debit increases Assets, Credit increases Liabilities..."*

Forget memorization for a moment and think like an engineer looking at a **system of pipes**:

> **The Law of Conservation of Value:**
> In double-entry bookkeeping, value **never** appears out of thin air and **never** vanishes into a black hole. Every single transaction is a **flow of value** moving through a pipe from a **Source** to a **Destination**.

- **Credit (CR) = The SOURCE** (where the value came **FROM**)
- **Debit (DR) = The DESTINATION** (where the value went **TO**)

Because every pipe has a start and an end, **the amount leaving the Source (Credit) ALWAYS equals the amount arriving at the Destination (Debit)**. That is why double-entry books are *mathematically guaranteed* to balance!

### Six Real-World Flows of Value in Sam's Burger Van

Let's trace six everyday events as pipes of value:

#### Flow 1: You invest `AUD 500` of your own savings to start the business
Value flows **from** your ownership stake (`Owner's Equity`) **into** the business bank account (`Checking Account`).

```mermaid
flowchart LR
    Source["SOURCE (Credit)\n3000 Owner's Equity\n-AUD 500"] -->|"AUD 500"| Dest["DESTINATION (Debit)\n1100 Checking Account\n+AUD 500"]
```

#### Flow 2: Dad lends the business `AUD 300` to buy extra stock
Value flows **from** a liability (`Loan Payable`) **into** the business bank account (`Checking Account`).

```mermaid
flowchart LR
    Source["SOURCE (Credit)\n2200 Loan Payable\n(Owed to Dad)"] -->|"AUD 300"| Dest["DESTINATION (Debit)\n1100 Checking Account\n+AUD 300"]
```

#### Flow 3: You buy `AUD 120` of buns, patties, and oil with your debit card
Value flows **from** your bank account (`Checking Account`) **into** ingredients consumed (`Ingredients Expense`).

```mermaid
flowchart LR
    Source["SOURCE (Credit)\n1100 Checking Account\n-AUD 120"] -->|"AUD 120"| Dest["DESTINATION (Debit)\n5100 Ingredients Expense\n+AUD 120"]
```

#### Flow 4: You sell `AUD 250` of burgers and shakes for cash
Value flows **from** your business's earning engine (`Sales Income`) **into** your cash till (`Cash`).

```mermaid
flowchart LR
    Source["SOURCE (Credit)\n4000 Sales / Income\n+AUD 250 earned"] -->|"AUD 250"| Dest["DESTINATION (Debit)\n1000 Cash\n+AUD 250 in till"]
```

#### Flow 5: You buy a `AUD 400` commercial blender on a 30-day supplier bill (not paid yet!)
Value flows **from** the supplier's credit (`Accounts Payable`) **into** your new equipment (`Kitchen Equipment` Asset). Notice **zero cash** moved yet!

```mermaid
flowchart LR
    Source["SOURCE (Credit)\n2100 Accounts Payable\n(Owed to Supplier)"] -->|"AUD 400"| Dest["DESTINATION (Debit)\n1500 Kitchen Equipment\n+AUD 400 Asset"]
```

#### Flow 6: Two weeks later, you pay off that `AUD 400` supplier bill from your bank
Value flows **from** your bank account (`Checking Account`) **into** clearing what you owed (`Accounts Payable`).

```mermaid
flowchart LR
    Source["SOURCE (Credit)\n1100 Checking Account\n-AUD 400"] -->|"AUD 400"| Dest["DESTINATION (Debit)\n2100 Accounts Payable\n(Debt cleared to AUD 0)"]
```

### Seeing the Whole System Together

When you connect all of those pipes, you get a complete map of how value circulates through a business:

```mermaid
flowchart TD
    Equity["3000 Owner's Equity\n(Owner Investment)"] -->|Start-up cash| Cash["1100 Checking / Cash"]
    Loans["2200 Loans & Credit\n(Borrowed Value)"] -->|Loan / Credit| Cash
    Income["4000 Sales Income\n(Value Earned)"] -->|Customer payments| Cash
    Cash -->|Pay running costs| Expenses["5000 Operating Expenses\n(Value Consumed)"]
    Cash -->|Buy equipment| Assets["1500 Equipment & Stock\n(Long-Term Value)"]
    Cash -->|Repay debt| Loans
    AP["2100 Accounts Payable\n(Unpaid Bills)"] -->|Buy on credit| Expenses
    Cash -->|Pay supplier bills| AP
```

Notice something magical about **Debits and Credits** in this diagram:
- Value flows **out of** Liabilities, Equity, and Income (so their normal balance is **Credit** — they are *Sources* of value).
- Value flows **into** Assets and Expenses (so their normal balance is **Debit** — they are *Destinations* of value).

### Why Accountants Never Use an Eraser

What if you accidentally enter `AUD 120` instead of `AUD 210`? In a spreadsheet you'd just delete the row. In real accountancy — and in Entry — **posted journal entries are immutable (cannot be erased)**.

Instead, you **Void** the mistake, which pumps the exact same `AUD 120` **backwards through the pipe** (a *reversing entry*) to cancel it out, and then record the correct `AUD 210` flow. That leaves an honest, tamper-proof **Audit Trail** showing what happened and why.

---

### Try It in Entry (5-Minute Mental Check)

Before moving to Chapter 4, trace these three flows in your head (Source = Credit, Destination = Debit):

1. You transfer `AUD 200` from the Cash till (`1000 Cash`) into your bank (`1100 Checking Account`).
   - *Answer:* **Credit** `1000 Cash` (Source) → **Debit** `1100 Checking Account` (Destination).
2. You pay `AUD 60` for market stall rent using your business credit card (`2000 Credit Card`).
   - *Answer:* **Credit** `2000 Credit Card` (Source) → **Debit** `5000 Rent Expense` (Destination).
3. You take `AUD 100` out of the business bank account for yourself (`Owner Draws`).
   - *Answer:* **Credit** `1100 Checking Account` (Source) → **Debit** `3300 Owner Draws` (Destination).

---

**Next:** [Chapter 2 — Getting Started & Daily Bookkeeping →](02-getting-started-and-daily-bookkeeping.md)
