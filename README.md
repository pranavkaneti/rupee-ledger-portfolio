# Rupee Ledger

Rupee Ledger is a full-stack personal expense tracker for recording income and spending in Indian rupees, setting monthly limits, and seeing where money goes. Each account has its own transactions, budgets, and dashboard.

[Live demo on Railway](https://rupee-ledger-production.up.railway.app/) · [Deployment notes](DEPLOYMENT.md)

The hosted demo is subject to its Railway usage limits. The screenshots use fictional records and show the app without requiring a demo account.

## Application screenshots

![Desktop dashboard with monthly totals, budget progress, spending charts, and transaction history](docs/screenshots/dashboard.png)

| Sign-in screen | Mobile dashboard |
| --- | --- |
| ![Rupee Ledger sign-in form with its illustrated sidebar](docs/screenshots/sign-in.png) | ![Phone-width dashboard showing balance cards, budget progress, and spending chart](docs/screenshots/mobile.png) |

## Features

- Register, sign in, and sign out. Each account has a private ledger.
- Add, edit, or delete income and expenses, with built-in categories for each type.
- Switch reporting months, search descriptions or categories, and filter the history by transaction type.
- View total income, expenses, and net balance in Indian rupees.
- Create, update, or remove a monthly budget and see the amount remaining or overspent.
- View a Chart.js breakdown of category spending and a comparison of income and expenses.

## Technologies

| Layer | Technology |
| --- | --- |
| Frontend | HTML, CSS, and browser JavaScript, using Fetch for API requests |
| Charts | Chart.js |
| Backend | Node.js and Express |
| Database | SQLite through Node’s built-in `node:sqlite` module |
| Authentication | Node’s scrypt password hashing and server-side sessions |
| Tests | Node’s test runner and Playwright Core with Chrome or Edge |
| Hosting | Railway with HTTPS and a persistent SQLite volume |

## Architecture

```mermaid
flowchart LR
    U["User"] --> F["Browser<br/>HTML, CSS, JavaScript and Chart.js"]
    F -->|"Fetch sends JSON and a session cookie"| A["Express REST API<br/>Validates inputs and checks account access"]
    A -->|"Parameterized SQL by user ID"| D[("SQLite<br/>Users, sessions, transactions and budgets")]
    D -->|"Rows and query results"| A
    A -->|"JSON response or status code"| F
```

When you save an expense, the browser sends `POST /api/transactions`. Express checks the session, validates the amount, date, and category, then saves the row for the signed-in user. The browser fetches `GET /api/overview/:month` again to refresh the totals, budget, history, and charts.

Money is stored as whole paise, so ₹120.50 becomes `12050`. Passwords are salted and hashed with scrypt. The browser holds an HTTP-only session cookie, and SQLite stores a hash of the random token. Hosted sessions require HTTPS and use a host-only, Secure, SameSite Strict cookie.

## Run locally

You’ll need [Node.js 24 or newer](https://nodejs.org/) and npm, which comes with Node.js.

1. Clone or download the repository and open its folder in a terminal.
2. Install the locked dependencies and start the server.

   ```sh
   npm ci
   npm start
   ```

3. Open [http://127.0.0.1:8780/](http://127.0.0.1:8780/) and choose **Create an account**. Use a password of at least 12 characters.
4. Add a transaction or set a budget. Press **Ctrl+C** in the terminal to stop the server.

The first start creates `data/ledger.sqlite` locally. The data folder and environment files are excluded from Git. On a Windows copy with dependencies already installed, `start.cmd` can start the app and can use an existing project-local Node runtime.

## Run the tests

```sh
npm test
node checks/browser.mjs
```

The API tests cover account isolation, login and logout, validation, budget calculations, SQLite persistence across a restart, and hosted security settings. The browser walkthrough covers registration, transaction changes, charts, filtering, and the mobile layout. It uses an installed Chrome or Edge browser. Set `BROWSER_PATH` to its executable if automatic detection fails.

## Project layout

| Path | Purpose |
| --- | --- |
| [public/](public/) | Sign-in page, dashboard, styling, and browser logic |
| [server.js](server.js) | Express routes, validation, and account-scoped database queries |
| [auth.js](auth.js) | Password hashing, session lifecycle, and authentication rate limits |
| [database.js](database.js) | SQLite schema and connection |
| [runtime.js](runtime.js) | Local and hosted startup settings |
| [test/](test/) and [checks/](checks/) | API and browser tests |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Railway volume, HTTPS, environment variables, and deployment checks |

## Scope

Rupee Ledger uses INR, predefined categories, and one SQLite database per deployment. Password recovery, email verification, and bank integration are outside this version.

## AI assistance

OpenAI Codex assisted with application implementation, testing, documentation, and deployment setup.
