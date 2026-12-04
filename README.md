# Smart Parking Slot Booking System (Cloud Architecture)

A fully working front-end prototype of a cloud-based smart parking system,
built with plain **HTML, CSS and JavaScript** (no frameworks needed — just
open `index.html` in a browser, or host the folder on any web server).

## Files

| File | Purpose |
|---|---|
| `index.html` | Landing page — Sign up / Login |
| `index.js` | Signup & login logic |
| `dashboard.html` | User dashboard — slot availability, booking, my bookings, notifications, profile |
| `dashboard.js` | Slot rendering, booking flow, QR payment, notifications, profile & vehicles |
| `admin.html` | Password-protected admin dashboard (full admin + delegated view-only login) |
| `admin.js` | Admin auth/roles, slot/capacity management, analytics, alerts, password change, access delegation |
| `app.js` | Shared **cloud data/API layer** used by every page (Modules 1–6) |
| `style.css` | Shared stylesheet for all pages |
| `gpay-qr.jpeg` | The admin's real UPI/GPay QR code, shown to users on the payment screen |

## New in this version

- **Slot status is now 100% user/admin controlled** — the random IoT
  sensor simulation that used to auto-flip bays to "occupied" has been
  turned off, and there's no more timer that silently moves a bay between
  Available/Reserved/Occupied on its own. Every status change comes from
  an explicit action:
  - **User**: booking a slot → **Reserved**; tapping **Enter Slot** →
    **Occupied**; tapping **Leave Slot** → back to **Reserved** (if time
    remains) or **Available** (if their time is up); **Cancel** → always
    frees the bay to **Available**.
  - **Admin**: Manage Slots now has **Available / Reserved / Occupied**
    override buttons on every bay, so the admin can directly set or
    correct a bay's status at any time (e.g. to free a stuck bay).
  - The background check (`BookingAPI.tickEntryLifecycle()` in `app.js`,
    polled every 5–6s) never changes a slot's status by itself. Its only
    jobs are the admin overstay alert and the user-facing extension flow
    described next.

- **Overstay extension & auto-charge** — if a user is still "Occupied"
  after their booked time ends, the dashboard shows **Alert 1**: a popup
  offering to extend by **+10 / +20 / +30 minutes** (pro-rated at the
  bay's hourly rate and added to their bill). If they don't respond
  within the grace window (`OVERSTAY_GRACE_MINUTES` in `app.js`, 2
  minutes by default for demo purposes), the booking is **automatically
  extended by 1 hour** and charged for it, and the dashboard shows
  **Alert 2** confirming the auto-extension and the extra amount owed.
  The admin is also notified (Alerts tab) both when the overstay starts
  and when the auto-extension happens.


- **Real payment QR** — the payment screen now shows the admin's actual
  uploaded GPay QR (`gpay-qr.jpeg`, UPI ID `baranidharanjayaraman@okaxis`)
  instead of a generated placeholder. Since it's a static personal QR, the
  exact amount is displayed next to it for the payer to enter manually —
  exactly like scanning a real shop QR code.
- **Admin-verified payment proof** — after paying, the user uploads a
  screenshot or PDF receipt (up to **30 MB**) as proof of payment. The
  booking moves to **Payment Under Review**; only the admin can open that
  proof and click **Mark as Paid**, which is the *only* way a booking
  becomes `confirmed`. The user-side "mark as paid" button has been
  removed entirely — payment confirmation is admin-controlled.
- **Cloud file storage for uploads** — proof files are stored in the
  browser's IndexedDB (`spbs_files_db`), standing in for real cloud object
  storage (S3 / Blob Storage / Cloud Storage) so large files never hit
  localStorage's small quota. Only lightweight metadata (file name, size,
  upload time) is kept on the booking record itself.
- **Entry gate** — the My Bookings table shows a dedicated **Entry**
  column (`✅ Allowed` only once the admin confirms payment, `⛔ Blocked`
  while pending or under review) since a user must be paid **and**
  admin-verified before entering the parking area.
- **System-wide notifications** — a 🔔 Notifications tab (with an unread
  badge) was added to the user dashboard. Any system/admin change — a new
  slot added, a proof submitted, a payment confirmed, a cancellation/
  refund, access granted — pushes a notification that **every** user can
  see.
- **Delegated view-only admin access** — from Admin → Settings, the admin
  (`baranidharan`) can grant specific registered users read-only access to
  the admin dashboard by their login email. Those users then sign in on the
  same `admin.html` page using their own account email + password, and see
  a "view only" banner; all add/remove/settings/"Mark as Paid" controls are
  hidden and also blocked in code, so they can look but never change
  anything.

## How to run

Just open `index.html` in any modern browser (or serve the folder with
`python -m http.server` / VS Code Live Server / any static web host).
All pages link to the same `app.js` "cloud" layer, so data stays in sync
across pages via the browser's localStorage — this simulates the
cloud database until you plug in a real backend (see below).

## Module → Code Mapping

1. **User Registration & Authentication** — `index.html/js` (signup, login) +
   `AuthAPI` in `app.js`; profile & vehicle management lives in
   `dashboard.html/js` (Profile tab).
2. **Slot Status Management** — `IoTAPI` in `app.js` manages each bay's
   status. This project uses **no physical or simulated sensors** — status
   moves between Available/Reserved/Occupied only through explicit actions:
   the user booking, checking in ("Enter Slot"), checking out ("Leave
   Slot"), or cancelling; and the admin adding/removing a bay or using the
   manual status override buttons in Manage Slots. (The object is still
   named `IoTAPI` for continuity with the rest of the code, not because it
   talks to any sensor.)
3. **Slot Booking & Reservation** — `BookingAPI` in `app.js`; UI in the
   "Available Slots" and booking modal of `dashboard.html/js`.
4. **Cloud Database & API** — `app.js` centralizes all data access behind
   `AuthAPI`, `IoTAPI`, `BookingAPI`, `PaymentAPI`, `AdminAPI`, `NotifAPI`.
   Currently backed by `localStorage`; replace the `Store` object with
   `fetch()` calls to your real cloud endpoints (see architecture below).
5. **Payment Gateway** — `PaymentAPI` + `FileStore` in `app.js`. The user
   scans the admin's real QR and uploads a proof file (≤30 MB, stored via
   `FileStore` in IndexedDB); `BookingAPI.submitPaymentProof` marks it
   "payment-review". Only `BookingAPI.approvePayment` (called from
   `admin.js`, admin-only) confirms it as paid. Cancelling a paid booking
   opens a refund case that's due within 2 days; only
   `BookingAPI.markRefunded` (admin-only) marks it refunded and notifies
   the user.
6. **Admin Dashboard & Notifications** — `admin.html/js` + `AdminAPI` /
   `NotifAPI`. Locked behind a login screen; **default credentials are
   username `baranidharan` / password `5555`**, changeable from the
   Settings tab.

## Suggested real cloud architecture (optional future extension)

The current project is a self-contained front-end prototype with **no
physical sensors and no backend** — everything below is only a sketch of
how you *could* extend it later; none of it is required or implemented.

```
 [ Mobile / Web App ]
         |
         v
 [ API Gateway ]  --auth-->  [ Cognito / Auth0 / Firebase Auth ]  (Module 1)
         |
         v
 [ Lambda / Cloud Functions / App Service ]  (business logic, Module 4)
         |            |                |                |
         v            v                v                v
   [ DynamoDB /   [ IoT Core /     [ Payment       [ SNS / SES /
     Firestore ]    MQTT Broker ]    Gateway API      FCM push ]
     (users,        (Module 2 —      e.g. Razorpay/    (Module 6
     bookings)       sensor data)    Stripe, Module 5]  alerts)
```

- **Module 1** → Cognito/Firebase Auth for signup/login + a `users` table
  storing profile & vehicle documents.
- **Module 2** (optional, not implemented) → if you later wanted real
  hardware, physical ultrasonic/IR sensors at each bay could publish
  occupancy over MQTT to AWS IoT Core / Azure IoT Hub, which would write to
  a `slots` table and push real-time updates via WebSockets. The current
  project instead manages this manually — see the Module → Code Mapping
  section above.
- **Module 3** → A booking Lambda/Cloud Function validates slot
  availability, locks the row, and writes to a `bookings` table.
- **Module 4** → API Gateway + serverless functions expose REST/GraphQL
  endpoints; the database is the single source of truth synced across
  all clients.
- **Module 5** → Integrate a certified gateway (Razorpay/Stripe/PayPal)
  for real UPI/QR/card payments and automatic refunds on cancellation.
- **Module 6** → An admin-only route protected by role-based access
  control (RBAC) in Cognito/Firebase custom claims; CloudWatch/Application
  Insights dashboards plus SNS/FCM push notifications for alerts.

## Notes

- Passwords are stored in plain text in this prototype for simplicity —
  in production always hash passwords (bcrypt/Argon2) server-side and
  never store or transmit them in plain text.
- The QR code is generated as a UPI deep-link (`upi://pay?...`) rendered
  through a public QR image service — replace with your payment
  gateway's official QR/checkout SDK for real transactions.
- Refunds are **not instant**: cancelling a paid booking sets it to
  "Refund Pending" (due within 2 days) and notifies the user of the
  timeline. The refund only becomes "Refunded" once the admin reviews it
  under Admin → Bookings and clicks **Confirm Refunded** — that action is
  what notifies the user their money has actually been sent back.
- Uploaded payment-proof files live in the browser's IndexedDB, which is
  local to that browser/device — it is a stand-in for real cloud object
  storage (S3/Blob/Cloud Storage) so a large 30 MB file never hits
  localStorage's ~5–10 MB quota. In production, upload proofs straight to
  cloud storage and store only the URL/key on the booking record.
