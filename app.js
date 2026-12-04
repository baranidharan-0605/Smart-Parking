/* ============================================================
   Smart Parking Slot Booking System
   app.js  -->  CLOUD DATABASE & API LAYER (Module 4)

   In a real deployment this file would be replaced by calls to
   a cloud backend, e.g.:
     - AWS: API Gateway + Lambda + DynamoDB/RDS + Cognito + IoT Core
     - Azure: App Service/Functions + Cosmos DB/SQL + AD B2C + IoT Hub
     - GCP: Cloud Run/Functions + Firestore + Identity Platform + IoT Core
   Every function below is written like a REST/cloud-function
   client (CloudAPI.*) so the localStorage engine underneath can
   be swapped for real fetch() calls to your cloud endpoints
   without changing any page logic.
   ============================================================ */

const DB_KEYS = {
  USERS: "spbs_users",
  SESSION: "spbs_session",
  SLOTS: "spbs_slots",
  BOOKINGS: "spbs_bookings",
  ADMIN: "spbs_admin",
  NOTIFS: "spbs_notifications",
  VIEW_ADMINS: "spbs_view_admins", // emails of users granted read-only admin dashboard access
};

// ---- Overstay / auto-extension config ----
// If a user is still "occupied" past their booked end time, they get this
// long to respond (extend or leave) before the system auto-extends their
// booking and bills them for it. Kept short here for demo purposes.
const OVERSTAY_GRACE_MINUTES = 2;
const OVERSTAY_GRACE_MS = OVERSTAY_GRACE_MINUTES * 60 * 1000;
const AUTO_EXTEND_MINUTES = 60; // auto-extension length when the user doesn't respond in time

/* ---------------- low level "cloud storage" engine ---------------- */
const Store = {
  get(key, fallback) {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  },
  set(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  },
};

/* ---------------- cloud file storage (payment proof uploads) ----------------
   Payment proof screenshots/receipts can be up to 30 MB, which is far past
   what localStorage can hold — so these files are kept in the browser's
   IndexedDB (acting as a stand-in for real cloud object storage such as
   Amazon S3 / Azure Blob Storage / Google Cloud Storage). Only small
   metadata (file name, size, upload time) is kept on the booking record
   itself in Store/localStorage. */
const FileStore = {
  MAX_BYTES: 30 * 1024 * 1024, // 30 MB upload limit
  _dbPromise: null,

  _openDb() {
    if (this._dbPromise) return this._dbPromise;
    this._dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open("spbs_files_db", 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("proofs", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this._dbPromise;
  },

  // Uploads a payment-proof file (image or PDF) to cloud file storage.
  async saveProof(bookingId, file) {
    if (file.size > this.MAX_BYTES) {
      return { ok: false, message: "File is too large — payment proof must be 30 MB or smaller." };
    }
    const db = await this._openDb();
    const id = "PROOF-" + Date.now();
    const record = {
      id,
      bookingId,
      fileName: file.name,
      fileType: file.type,
      fileSize: file.size,
      blob: file,
      uploadedAt: new Date().toISOString(),
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction("proofs", "readwrite");
      tx.objectStore("proofs").put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return { ok: true, proofId: id, fileName: file.name, fileSize: file.size };
  },

  async getProof(proofId) {
    const db = await this._openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("proofs", "readonly");
      const req = tx.objectStore("proofs").get(proofId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },

  async deleteProof(proofId) {
    try {
      const db = await this._openDb();
      const tx = db.transaction("proofs", "readwrite");
      tx.objectStore("proofs").delete(proofId);
    } catch (e) {
      /* best-effort cleanup only */
    }
  },
};

/* ---------------- seed data (first run) ---------------- */
function seedDatabase() {
  if (!localStorage.getItem(DB_KEYS.ADMIN)) {
    Store.set(DB_KEYS.ADMIN, { username: "baranidharan", password: "5555" });
  }
  if (!localStorage.getItem(DB_KEYS.USERS)) {
    Store.set(DB_KEYS.USERS, []);
  }
  if (!localStorage.getItem(DB_KEYS.BOOKINGS)) {
    Store.set(DB_KEYS.BOOKINGS, []);
  }
  if (!localStorage.getItem(DB_KEYS.NOTIFS)) {
    Store.set(DB_KEYS.NOTIFS, []);
  }
  if (!localStorage.getItem(DB_KEYS.SLOTS)) {
    const floors = ["Ground Floor", "Level 1", "Level 2"];
    const slots = [];
    let counter = 1;
    floors.forEach((floor, fIdx) => {
      for (let i = 1; i <= 6; i++) {
        slots.push({
          id: "SLOT-" + String(counter).padStart(3, "0"),
          name: "P" + (fIdx + 1) + "-" + i,
          floor: floor,
          pricePerHour: 20 + fIdx * 5,
          status: "available", // no more random IoT occupancy — starts clean, user/admin control it
          lastUpdated: new Date().toISOString(),
          activeBookingId: null, // set while a booking has this bay held (available/reserved/occupied)
        });
        counter++;
      }
    });
    Store.set(DB_KEYS.SLOTS, slots);
  }
}
seedDatabase();

/* ============================================================
   MODULE 1: USER REGISTRATION & AUTHENTICATION
   ============================================================ */
const AuthAPI = {
  signup({ name, email, password, phone }) {
    const users = Store.get(DB_KEYS.USERS, []);
    if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
      return { ok: false, message: "An account with this email already exists." };
    }
    const newUser = {
      id: "USR-" + Date.now(),
      name,
      email,
      phone,
      password, // NOTE: in production, hash with bcrypt/Argon2 server-side, never store plain text
      vehicles: [],
      createdAt: new Date().toISOString(),
    };
    users.push(newUser);
    Store.set(DB_KEYS.USERS, users);
    return { ok: true, user: newUser };
  },

  login(email, password) {
    const users = Store.get(DB_KEYS.USERS, []);
    const user = users.find(
      (u) => u.email.toLowerCase() === email.toLowerCase() && u.password === password
    );
    if (!user) return { ok: false, message: "Invalid email or password." };
    Store.set(DB_KEYS.SESSION, { userId: user.id, loginAt: new Date().toISOString() });
    return { ok: true, user };
  },

  logout() {
    localStorage.removeItem(DB_KEYS.SESSION);
  },

  currentUser() {
    const session = Store.get(DB_KEYS.SESSION, null);
    if (!session) return null;
    const users = Store.get(DB_KEYS.USERS, []);
    return users.find((u) => u.id === session.userId) || null;
  },

  updateUser(userId, patch) {
    const users = Store.get(DB_KEYS.USERS, []);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx === -1) return { ok: false };
    users[idx] = { ...users[idx], ...patch };
    Store.set(DB_KEYS.USERS, users);
    return { ok: true, user: users[idx] };
  },

  addVehicle(userId, vehicleNumber, vehicleType) {
    const users = Store.get(DB_KEYS.USERS, []);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx === -1) return { ok: false, message: "User not found." };
    const exists = users[idx].vehicles.some(
      (v) => v.number.toUpperCase() === vehicleNumber.toUpperCase()
    );
    if (exists) return { ok: false, message: "Vehicle already added." };
    users[idx].vehicles.push({
      id: "VEH-" + Date.now(),
      number: vehicleNumber.toUpperCase(),
      type: vehicleType,
    });
    Store.set(DB_KEYS.USERS, users);
    return { ok: true, user: users[idx] };
  },

  removeVehicle(userId, vehicleId) {
    const users = Store.get(DB_KEYS.USERS, []);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx === -1) return { ok: false };
    users[idx].vehicles = users[idx].vehicles.filter((v) => v.id !== vehicleId);
    Store.set(DB_KEYS.USERS, users);
    return { ok: true, user: users[idx] };
  },
};

/* ============================================================
   MODULE 2: SLOT STATUS MANAGEMENT
   (No physical or simulated sensors — status is set only by explicit
   user actions [book / enter / leave / cancel] or explicit admin
   actions [add/remove a bay, or the manual status override buttons].
   Kept as "IoTAPI" for naming continuity with the rest of the code, but
   there is no sensor hardware or simulation involved.)
   ============================================================ */
const IoTAPI = {
  getSlots() {
    return Store.get(DB_KEYS.SLOTS, []);
  },

  addSlot({ name, floor, pricePerHour }) {
    const slots = Store.get(DB_KEYS.SLOTS, []);
    const id = "SLOT-" + String(slots.length + 1).padStart(3, "0") + "-" + Date.now().toString().slice(-4);
    slots.push({
      id,
      name,
      floor,
      pricePerHour: Number(pricePerHour) || 20,
      status: "available",
      lastUpdated: new Date().toISOString(),
      activeBookingId: null,
    });
    Store.set(DB_KEYS.SLOTS, slots);
    NotifAPI.push(`New parking bay "${name}" (${floor}) added by admin.`, "info");
    return { ok: true, slots };
  },

  removeSlot(slotId) {
    let slots = Store.get(DB_KEYS.SLOTS, []);
    slots = slots.filter((s) => s.id !== slotId);
    Store.set(DB_KEYS.SLOTS, slots);
    return { ok: true, slots };
  },

  // Slot status note: there is no sensor hardware or simulation anywhere
  // in this project. Status is changed ONLY by explicit actions:
  //   - user: booking a slot, Enter Slot, Leave Slot, Cancel booking
  //   - admin: Add/Remove slot, or the manual Available/Reserved/Occupied
  //     override buttons in Manage Slots (see adminSetSlotStatus below)

  // Manual admin override — lets the admin directly set a bay's status
  // (e.g. to free a stuck bay or take one out of service), independent of
  // any booking. Does not touch activeBookingId unless freeing to
  // "available", so it won't silently orphan an in-progress booking.
  adminSetSlotStatus(slotId, status) {
    if (!AdminAPI.isFullAdmin()) {
      return { ok: false, message: "Only the admin can do that." };
    }
    return this.setSlotStatus(slotId, status);
  },

  // Low-level slot status setter used by the booking lifecycle.
  //   - setSlotStatus(id, "available")            -> frees the bay, clears activeBookingId
  //   - setSlotStatus(id, "available", bookingId)  -> bay LOOKS available but is held for this booking
  //   - setSlotStatus(id, "reserved"/"occupied", bookingId) -> bay is held & shows that status
  setSlotStatus(slotId, status, bookingId) {
    const slots = Store.get(DB_KEYS.SLOTS, []);
    const idx = slots.findIndex((s) => s.id === slotId);
    if (idx === -1) return { ok: false };
    slots[idx].status = status;
    slots[idx].lastUpdated = new Date().toISOString();
    if (status === "available" && bookingId === undefined) {
      slots[idx].activeBookingId = null; // freeing the bay entirely
    } else if (bookingId !== undefined) {
      slots[idx].activeBookingId = bookingId;
    }
    Store.set(DB_KEYS.SLOTS, slots);
    return { ok: true, slots };
  },
};

/* ============================================================
   MODULE 3: SLOT BOOKING & RESERVATION
   ============================================================ */
const BookingAPI = {
  getBookings() {
    return Store.get(DB_KEYS.BOOKINGS, []);
  },

  getUserBookings(userId) {
    return this.getBookings().filter((b) => b.userId === userId);
  },

  // Returns the absolute start/end Date objects for a booking's time window.
  getWindow(booking) {
    const start = new Date(`${booking.date}T${booking.startTime}:00`);
    const end = new Date(start.getTime() + Number(booking.durationHours) * 60 * 60 * 1000);
    return { start, end };
  },

  createBooking({ userId, slotId, vehicleNumber, date, startTime, durationHours }) {
    const slots = Store.get(DB_KEYS.SLOTS, []);
    const slot = slots.find((s) => s.id === slotId);
    if (!slot) return { ok: false, message: "Slot not found." };
    if (slot.status !== "available" || slot.activeBookingId) {
      return { ok: false, message: "This slot is no longer available." };
    }
    const amount = Math.round(slot.pricePerHour * Number(durationHours));
    const booking = {
      id: "BKG-" + Date.now(),
      userId,
      slotId,
      slotName: slot.name,
      floor: slot.floor,
      vehicleNumber,
      date,
      startTime,
      durationHours: Number(durationHours),
      amount,
      status: "pending-payment", // pending-payment | payment-review | confirmed | cancelled
      paymentId: null,
      proof: null, // { proofId, fileName, fileSize, submittedAt }
      refund: null, // { status: pending|refunded, amount, initiatedAt, dueDate, refundedAt, refundedBy }
      // ---- entry/exit lifecycle (Module 2/3): drives the slot's live status ----
      entryStatus: "not_entered", // not_entered | reserved | occupied | completed
      enteredAt: null,
      leftAt: null,
      overstayAlertedAt: null, // last time the admin was alerted about this overstay
      overstayGraceStartedAt: null, // when the "please extend or leave" window started
      autoExtendedAckPending: false, // true right after an auto-extension, until the user is shown Alert 2
      extensions: [], // [{ minutes, amount, type: "manual"|"auto", at }]
      createdAt: new Date().toISOString(),
    };
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    bookings.push(booking);
    Store.set(DB_KEYS.BOOKINGS, bookings);

    // Reserve the bay immediately — this is the user's own action (booking
    // it), so there's no automatic/timed transition involved.
    IoTAPI.setSlotStatus(slotId, "reserved", booking.id);
    return { ok: true, booking };
  },

  cancelBooking(bookingId) {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    const booking = bookings[idx];
    const wasPaid = booking.status === "confirmed";
    const proofId = booking.proof ? booking.proof.proofId : null;
    booking.status = "cancelled";
    booking.cancelledAt = new Date().toISOString();

    // If the booking was already paid & admin-confirmed, open a refund
    // case. The refund is NOT instant — it stays "pending" until the
    // admin reviews it in the dashboard and marks it as refunded.
    if (wasPaid) {
      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 2);
      booking.refund = {
        status: "pending", // pending | refunded
        amount: booking.amount,
        initiatedAt: booking.cancelledAt,
        dueDate: dueDate.toISOString(),
        refundedAt: null,
        refundedBy: null,
      };
    }

    Store.set(DB_KEYS.BOOKINGS, bookings);

    // free the physical bay again
    IoTAPI.setSlotStatus(booking.slotId, "available");

    // release the stored payment-proof file, if any
    if (proofId) FileStore.deleteProof(proofId);

    if (wasPaid) {
      NotifAPI.push(
        `Booking ${booking.id} cancelled. Your payment of ₹${booking.amount} will be refunded within 2 days.`,
        "alert"
      );
    }
    return { ok: true, booking, refundPending: wasPaid };
  },

  // Module 6 (admin side): admin reviews a cancelled-but-paid booking and
  // confirms the refund has actually been sent back to the user. This is
  // the ONLY way a refund moves from "pending" to "refunded".
  markRefunded(bookingId) {
    if (!AdminAPI.isFullAdmin()) {
      return { ok: false, message: "Only the admin can confirm a refund." };
    }
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    const booking = bookings[idx];
    if (!booking.refund || booking.refund.status !== "pending") {
      return { ok: false, message: "This booking has no pending refund." };
    }
    PaymentAPI.refund(booking.paymentId, booking.amount);
    booking.refund.status = "refunded";
    booking.refund.refundedAt = new Date().toISOString();
    booking.refund.refundedBy = AdminAPI.getLabel();
    Store.set(DB_KEYS.BOOKINGS, bookings);
    NotifAPI.push(
      `Refund of ₹${booking.amount} for booking ${booking.id} (${booking.slotName}) has been confirmed and processed by admin.`,
      "info"
    );
    return { ok: true, booking };
  },

  // ---- entry/exit lifecycle (user side) ----
  // User checks in once they physically park in their reserved bay.
  enterSlot(bookingId) {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    const booking = bookings[idx];
    if (booking.status !== "confirmed") {
      return { ok: false, message: "Entry is only allowed once the admin has confirmed your payment." };
    }
    const { start, end } = this.getWindow(booking);
    const now = new Date();
    if (now < start) return { ok: false, message: "Your booking window hasn't started yet." };
    if (now >= end) return { ok: false, message: "Your booking window has already ended." };
    if (booking.entryStatus === "occupied") return { ok: false, message: "You're already checked in." };

    booking.entryStatus = "occupied";
    booking.enteredAt = now.toISOString();
    Store.set(DB_KEYS.BOOKINGS, bookings);
    IoTAPI.setSlotStatus(booking.slotId, "occupied", booking.id);
    return { ok: true, booking };
  },

  // User leaves the bay. If their booked time hasn't finished yet, the bay
  // goes back to "reserved" (they can re-enter later in their window). If
  // their time is already up, the bay is freed back to "available".
  leaveSlot(bookingId) {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    const booking = bookings[idx];
    if (booking.entryStatus !== "occupied") {
      return { ok: false, message: "You're not currently checked in." };
    }
    const { end } = this.getWindow(booking);
    const now = new Date();
    booking.leftAt = now.toISOString();
    booking.overstayGraceStartedAt = null;
    booking.overstayAlertedAt = null;

    if (now >= end) {
      booking.entryStatus = "completed";
      Store.set(DB_KEYS.BOOKINGS, bookings);
      IoTAPI.setSlotStatus(booking.slotId, "available");
    } else {
      booking.entryStatus = "reserved";
      Store.set(DB_KEYS.BOOKINGS, bookings);
      IoTAPI.setSlotStatus(booking.slotId, "reserved", booking.id);
    }
    return { ok: true, booking };
  },

  // Shared mutation logic for extending a booking's time — adds the
  // pro-rated charge for the extra minutes and resets overstay tracking
  // so the newly-extended end time is what gets checked next.
  _applyExtension(booking, slot, minutes, type) {
    const pricePerHour = slot ? slot.pricePerHour : 0;
    const extraAmount = Math.round(pricePerHour * (minutes / 60));
    booking.durationHours = Number((booking.durationHours + minutes / 60).toFixed(4));
    booking.amount += extraAmount;
    booking.extensions = booking.extensions || [];
    booking.extensions.push({ minutes, amount: extraAmount, type, at: new Date().toISOString() });
    booking.overstayGraceStartedAt = null;
    booking.overstayAlertedAt = null;
    if (type === "auto") booking.autoExtendedAckPending = true;
    return extraAmount;
  },

  // User-triggered (Alert 1's +10/+20/+30 min buttons): extend a
  // currently-occupied booking and add the pro-rated charge.
  extendBooking(bookingId, minutes) {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    const booking = bookings[idx];
    if (booking.status !== "confirmed" || booking.entryStatus !== "occupied") {
      return { ok: false, message: "This booking isn't eligible for an extension right now." };
    }
    const slots = Store.get(DB_KEYS.SLOTS, []);
    const slot = slots.find((s) => s.id === booking.slotId);
    const extraAmount = this._applyExtension(booking, slot, minutes, "manual");
    Store.set(DB_KEYS.BOOKINGS, bookings);
    return { ok: true, booking, extraAmount };
  },

  // Called once the user has been shown Alert 2 (the "you were
  // auto-extended" notice) so it doesn't pop up again.
  acknowledgeAutoExtension(bookingId) {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false };
    bookings[idx].autoExtendedAckPending = false;
    Store.set(DB_KEYS.BOOKINGS, bookings);
    return { ok: true };
  },

  // Background tick — call this periodically. It does NOT change any
  // slot's status. It only:
  //  1) alerts the admin (at most every 5 min) while a booking is
  //     overstaying — i.e. its time is up but it's still "occupied";
  //  2) once a grace period (OVERSTAY_GRACE_MS) passes with no response
  //     from the user (no manual extension, no leaving), automatically
  //     extends the booking by AUTO_EXTEND_MINUTES and charges for it.
  // The user-facing "extend your time?" prompt (Alert 1) and the
  // "you were auto-extended" notice (Alert 2) are shown by the dashboard
  // page itself, driven by the fields this tick updates.
  tickEntryLifecycle() {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const slots = Store.get(DB_KEYS.SLOTS, []);
    const now = new Date();
    let changed = false;

    bookings.forEach((booking) => {
      if (booking.status !== "confirmed") return;
      if (booking.entryStatus !== "occupied") return;
      const { end } = this.getWindow(booking);
      if (now < end) return;

      if (!booking.overstayGraceStartedAt) {
        booking.overstayGraceStartedAt = now.toISOString();
        changed = true;
      }

      const lastAlert = booking.overstayAlertedAt ? new Date(booking.overstayAlertedAt) : null;
      if (!lastAlert || now - lastAlert > 5 * 60 * 1000) {
        NotifAPI.push(
          `⚠️ Overstay alert: booking ${booking.id} (slot ${booking.slotName}, vehicle ${booking.vehicleNumber}) is past its booked time and the vehicle has not left the bay.`,
          "alert"
        );
        booking.overstayAlertedAt = now.toISOString();
        changed = true;
      }

      const graceStarted = new Date(booking.overstayGraceStartedAt);
      if (now - graceStarted >= OVERSTAY_GRACE_MS) {
        const slot = slots.find((s) => s.id === booking.slotId);
        const extraAmount = this._applyExtension(booking, slot, AUTO_EXTEND_MINUTES, "auto");
        NotifAPI.push(
          `⏱️ Booking ${booking.id} (slot ${booking.slotName}, vehicle ${booking.vehicleNumber}) was auto-extended by ${AUTO_EXTEND_MINUTES} min — no response in time. Extra charge: ₹${extraAmount}.`,
          "alert"
        );
        changed = true;
      }
    });

    if (changed) Store.set(DB_KEYS.BOOKINGS, bookings);
  },

  // Module 5 (user side): a payment proof file (screenshot/receipt) has been
  // uploaded to cloud storage for this booking. The booking now waits for
  // admin verification — the user can no longer self-mark it as paid.
  submitPaymentProof(bookingId, proofId, fileMeta) {
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    bookings[idx].status = "payment-review";
    bookings[idx].proof = {
      proofId,
      fileName: fileMeta.fileName,
      fileSize: fileMeta.fileSize,
      submittedAt: new Date().toISOString(),
    };
    Store.set(DB_KEYS.BOOKINGS, bookings);
    NotifAPI.push(
      `Payment proof uploaded for booking ${bookings[idx].id} (${bookings[idx].slotName}). Awaiting admin confirmation.`,
      "info"
    );
    return { ok: true, booking: bookings[idx] };
  },

  // Module 6 (admin side): admin reviews the uploaded proof and marks the
  // booking as paid. This is the ONLY way a booking becomes "confirmed".
  approvePayment(bookingId) {
    if (!AdminAPI.isFullAdmin()) {
      return { ok: false, message: "Only the admin can confirm a payment." };
    }
    const bookings = Store.get(DB_KEYS.BOOKINGS, []);
    const idx = bookings.findIndex((b) => b.id === bookingId);
    if (idx === -1) return { ok: false, message: "Booking not found." };
    const booking = bookings[idx];
    if (booking.status !== "payment-review") {
      return { ok: false, message: "This booking has no payment proof awaiting review." };
    }
    const payment = PaymentAPI.confirmPayment(booking.id, booking.amount);
    booking.status = "confirmed";
    booking.paymentId = payment.paymentId;
    booking.confirmedBy = AdminAPI.getLabel();
    booking.confirmedAt = new Date().toISOString();
    Store.set(DB_KEYS.BOOKINGS, bookings);
    NotifAPI.push(
      `Payment confirmed by admin for booking ${booking.id} (${booking.slotName}). Vehicle ${booking.vehicleNumber} may now enter.`,
      "info"
    );
    return { ok: true, booking };
  },
};

/* ============================================================
   MODULE 5: PAYMENT GATEWAY (QR based)
   ============================================================ */
const PaymentAPI = {
  // Real merchant UPI details for the scan-and-pay QR shown to users.
  // This is a static QR image (gpay-qr.jpeg) uploaded by the admin, so the
  // amount is NOT embedded in it — the exact amount is shown next to the
  // QR and the payer enters it manually in their UPI app, exactly like
  // scanning any real-world shop/merchant QR code.
  merchant: {
    name: "BARANIDHARAN",
    upiId: "baranidharanjayaraman@okaxis",
    qrImage: "gpay-qr.jpeg",
  },

  getQrImage() {
    return this.merchant.qrImage;
  },

  // Simulates the gateway confirming a successful scan-and-pay.
  confirmPayment(bookingId, amount) {
    const paymentId = "PAY-" + Date.now();
    const payments = Store.get("spbs_payments", []);
    payments.push({
      id: paymentId,
      bookingId,
      amount,
      method: "UPI / QR",
      status: "success",
      time: new Date().toISOString(),
    });
    Store.set("spbs_payments", payments);
    return { ok: true, paymentId, receipt: payments[payments.length - 1] };
  },

  refund(paymentId, amount) {
    const refunds = Store.get("spbs_refunds", []);
    const refund = {
      id: "RFD-" + Date.now(),
      paymentId,
      amount,
      status: "processed",
      time: new Date().toISOString(),
    };
    refunds.push(refund);
    Store.set("spbs_refunds", refunds);
    return refund;
  },

  getReceipt(paymentId) {
    const payments = Store.get("spbs_payments", []);
    return payments.find((p) => p.id === paymentId) || null;
  },
};

/* ============================================================
   MODULE 6: ADMIN DASHBOARD & NOTIFICATIONS
   ============================================================ */
const AdminAPI = {
  getCreds() {
    return Store.get(DB_KEYS.ADMIN, { username: "baranidharan", password: "5555" });
  },

  // Full admin login (username + password) OR a delegated view-only login
  // using a registered user's own login email + their own account password.
  // Delegated users must first be granted access by the admin (grantViewAccess).
  login(usernameOrEmail, password) {
    const creds = this.getCreds();
    const idInput = usernameOrEmail.trim().toLowerCase();

    // 1) Full admin
    if (idInput === creds.username.toLowerCase() && password === creds.password) {
      sessionStorage.setItem("spbs_admin_session", "true");
      sessionStorage.setItem("spbs_admin_role", "admin");
      sessionStorage.setItem("spbs_admin_label", creds.username);
      return { ok: true, role: "admin" };
    }

    // 2) Delegated view-only user (login with their normal email + password)
    const viewAdmins = this.listViewAdmins(); // array of emails
    if (viewAdmins.some((e) => e.toLowerCase() === idInput)) {
      const users = Store.get(DB_KEYS.USERS, []);
      const user = users.find((u) => u.email.toLowerCase() === idInput && u.password === password);
      if (user) {
        sessionStorage.setItem("spbs_admin_session", "true");
        sessionStorage.setItem("spbs_admin_role", "viewer");
        sessionStorage.setItem("spbs_admin_label", user.name);
        return { ok: true, role: "viewer" };
      }
    }

    return { ok: false, message: "Invalid login ID or password, or you do not have dashboard access." };
  },

  isLoggedIn() {
    return sessionStorage.getItem("spbs_admin_session") === "true";
  },

  getRole() {
    return sessionStorage.getItem("spbs_admin_role") || null;
  },

  getLabel() {
    return sessionStorage.getItem("spbs_admin_label") || "";
  },

  isFullAdmin() {
    return this.isLoggedIn() && this.getRole() === "admin";
  },

  logout() {
    sessionStorage.removeItem("spbs_admin_session");
    sessionStorage.removeItem("spbs_admin_role");
    sessionStorage.removeItem("spbs_admin_label");
  },

  changePassword(currentPassword, newPassword) {
    const creds = this.getCreds();
    if (currentPassword !== creds.password) {
      return { ok: false, message: "Current password is incorrect." };
    }
    Store.set(DB_KEYS.ADMIN, { ...creds, password: newPassword });
    return { ok: true };
  },

  /* ---------------- delegated view-only dashboard access ---------------- */
  listViewAdmins() {
    return Store.get(DB_KEYS.VIEW_ADMINS, []);
  },

  grantViewAccess(email) {
    const users = Store.get(DB_KEYS.USERS, []);
    const user = users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
    if (!user) return { ok: false, message: "No registered user found with that login email." };

    const list = this.listViewAdmins();
    if (list.some((e) => e.toLowerCase() === user.email.toLowerCase())) {
      return { ok: false, message: "This user already has view access." };
    }
    list.push(user.email);
    Store.set(DB_KEYS.VIEW_ADMINS, list);
    NotifAPI.push(`${user.name} was granted read-only admin dashboard access.`, "info");
    return { ok: true, list };
  },

  revokeViewAccess(email) {
    let list = this.listViewAdmins();
    list = list.filter((e) => e.toLowerCase() !== email.toLowerCase());
    Store.set(DB_KEYS.VIEW_ADMINS, list);
    return { ok: true, list };
  },

  analytics() {
    const slots = IoTAPI.getSlots();
    const bookings = BookingAPI.getBookings();
    const users = Store.get(DB_KEYS.USERS, []);
    const confirmed = bookings.filter((b) => b.status === "confirmed");
    const revenue = confirmed.reduce((sum, b) => sum + b.amount, 0);
    return {
      totalSlots: slots.length,
      available: slots.filter((s) => s.status === "available").length,
      occupied: slots.filter((s) => s.status === "occupied").length,
      booked: slots.filter((s) => s.status === "reserved").length,
      totalUsers: users.length,
      totalBookings: bookings.length,
      confirmedBookings: confirmed.length,
      pendingReview: bookings.filter((b) => b.status === "payment-review").length,
      refundsPending: bookings.filter((b) => b.refund && b.refund.status === "pending").length,
      cancelledBookings: bookings.filter((b) => b.status === "cancelled").length,
      revenue,
    };
  },
};

const NotifAPI = {
  push(message, type = "info") {
    const notifs = Store.get(DB_KEYS.NOTIFS, []);
    notifs.unshift({
      id: "NOTIF-" + Date.now() + Math.floor(Math.random() * 1000),
      message,
      type,
      time: new Date().toISOString(),
    });
    Store.set(DB_KEYS.NOTIFS, notifs.slice(0, 50)); // keep latest 50
  },
  getAll() {
    return Store.get(DB_KEYS.NOTIFS, []);
  },
};

/* ---------------- small UI helpers reused across pages ---------------- */
function showToast(message) {
  let toast = document.getElementById("global-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "global-toast";
    toast.className = "toast";
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}

function timeAgo(isoString) {
  const diff = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
  if (diff < 60) return diff + "s ago";
  if (diff < 3600) return Math.floor(diff / 60) + "m ago";
  if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
  return Math.floor(diff / 86400) + "d ago";
}

function requireLogin() {
  const user = AuthAPI.currentUser();
  if (!user) {
    window.location.href = "index.html";
    return null;
  }
  return user;
}
