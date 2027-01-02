
export const ENDPOINTS = Object.freeze({
  auth: {
    register: '/auth/register',
    login: '/auth/login',
    google: '/auth/google',
    apple: '/auth/apple',
    refresh: '/auth/refresh',
    logout: '/auth/logout',
    forgotPassword: '/auth/password/forgot', // POST {identifier} -> {detail}; always 200 (never reveals if the account exists)
    verifyResetCode: '/auth/password/verify', // POST {identifier, code} -> {reset_token, expires_in}
    resetPassword: '/auth/password/reset', // POST {reset_token, new_password} -> {detail}
  },
  profile: {
    me: '/profile/me',
    closeAccount: '/profile/me',
    preferences: '/profile/preferences',
    settings: '/profile/settings',
    legalAccept: '/profile/legal/accept', // POST {terms_version, privacy_version}
  },
  wallet: {
    balance: '/wallet/balance',
    analytics: '/wallet/analytics',
    fund: '/wallet/fund',
    send: '/wallet/send',
    recipient: '/wallet/recipient', // GET ?q=<KPT id | @handle | email> -> { full_name, kapita_id, handle }: who an ID belongs to
    transactions: '/wallet/transactions',
    beneficiaries: '/wallet/beneficiaries',
  },
  // Payment PIN + biometric confirmation (see Backend/src/paysecurity). Money-out calls carry the header
  // `X-Confirmation-Token: <token from confirm>`; without one they fail 403 {code: 'pin_required'}.
  security: {
    status: '/security/status', // GET -> {pin_set, pin_length, pin_required, locked_until, biometric_devices[]}
    pin: '/security/pin', // POST {pin, password}: first-time setup
    pinChange: '/security/pin/change', // POST {current_pin, new_pin}
    pinReset: '/security/pin/reset', // POST {password, new_pin}: forgot PIN; also revokes biometrics
    confirm: '/security/confirm', // POST {pin} | {device_id, device_secret} -> {confirmation_token, expires_in}
    biometricEnable: '/security/biometric/enable', // POST {pin, device_name} -> {device_id, device_secret} (secret shown once)
    biometricDisable: '/security/biometric/disable', // POST {device_id}
  },
  notifications: {
    inbox: '/notifications/inbox', // GET ?limit&before_id -> {unread, items}
    read: '/notifications/read', // POST {ids?}
    devices: '/notifications/devices', // POST {token, platform}
    removeDevice: '/notifications/devices/remove', // POST {token}
  },
  routing: {
    route: '/routing/route', // GET ?from_lat&from_lng&to_lat&to_lng -> road distance, traffic-aware ETA, polyline
  },
  rides: {
    list: '/rides/', // GET ?limit&offset: your rides, newest first
    book: '/rides/book',
    detail: (ref) => `/rides/${encodeURIComponent(ref)}`,
    cancel: (ref) => `/rides/${encodeURIComponent(ref)}/cancel`,
  },
  driver: {
    me: '/driver/me',
    register: '/driver/register',
    status: '/driver/status',
    location: '/driver/location',
    active: '/driver/active',
    rides: '/driver/rides',
    summary: '/driver/summary',
    arrived: (ref) => `/driver/rides/${encodeURIComponent(ref)}/arrived`,
    start: (ref) => `/driver/rides/${encodeURIComponent(ref)}/start`,
    complete: (ref) => `/driver/rides/${encodeURIComponent(ref)}/complete`,
  },
  food: {
    restaurants: '/food/restaurants',
    restaurant: (slug) => `/food/restaurants/${encodeURIComponent(slug)}`,
    deliveryEstimate: (slug) => `/food/restaurants/${encodeURIComponent(slug)}/delivery-estimate`, // GET ?lat&lng (signed in)
    orders: '/food/orders',
    confirmOrder: (ref) => `/food/orders/${encodeURIComponent(ref)}/confirm`,
    cancelOrder: (ref) => `/food/orders/${encodeURIComponent(ref)}/cancel`,
    reviews: (slug) => `/food/restaurants/${encodeURIComponent(slug)}/reviews`, // GET
    favourites: '/food/favourites', // GET my favourites
    favourite: (slug) => `/food/favourites/${encodeURIComponent(slug)}`, // POST add / DELETE remove
    promoCheck: '/food/promo/check', // POST { restaurant, code, subtotal } -> { valid, discount, message }
    reorder: (ref) => `/food/orders/${encodeURIComponent(ref)}/reorder`, // GET what can be re-added
    review: (ref) => `/food/orders/${encodeURIComponent(ref)}/review`, // POST { rating, comment, dishes: [{ item_id, rating }] }
    reservations: '/food/reservations',
    cancelReservation: (ref) => `/food/reservations/${encodeURIComponent(ref)}/cancel`,
    vendor: {
      me: '/food/vendor/me',
      register: '/food/vendor/register',
      store: '/food/vendor/store',
      summary: '/food/vendor/summary',
      menu: '/food/vendor/menu',
      menuItem: (id) => `/food/vendor/menu/${id}`, // PATCH / DELETE
      menuReorder: '/food/vendor/menu/reorder', // POST { ids: [...] } in the new order
      menuSoldOut: (id) => `/food/vendor/menu/${id}/sold-out`, // POST { sold_out }
      menuOptions: (id) => `/food/vendor/menu/${id}/options`, // PUT { groups: [...] }
      promos: '/food/vendor/promos', // GET / POST
      promo: (id) => `/food/vendor/promos/${id}`, // PATCH / DELETE
      storeImageUploadUrl: '/food/vendor/store/image/upload-url',
      storeImage: '/food/vendor/store/image',
      dishImageUploadUrl: (id) => `/food/vendor/menu/${id}/image/upload-url`,
      dishImage: (id) => `/food/vendor/menu/${id}/image`,
      orders: '/food/vendor/orders',
      orderStatus: (ref) => `/food/vendor/orders/${encodeURIComponent(ref)}/status`,
    },
  },
  directory: {
    listings: '/directory/listings',
    listing: (id) => `/directory/listings/${id}`,
    listingImage: (id) => `/directory/listings/${id}/image`,
    listingImageUploadUrl: (id) => `/directory/listings/${id}/image/upload-url`,
    search: '/directory/search',
    reviews: (id) => `/directory/listings/${id}/reviews`,
    bookmark: (id) => `/directory/listings/${id}/bookmark`,
    bookmarks: '/directory/bookmarks',
    mine: '/directory/mine',
    reports: '/directory/reports',
  },
  bills: {
    categories: '/bills/categories',
    billers: (categoryCode) => `/bills/categories/${categoryCode}/billers`,
    items: (billerCode) => `/bills/billers/${billerCode}/items`,
    validate: '/bills/validate', // POST {biller_code, item_code, customer_id}
    pay: '/bills/pay', // POST, Idempotency-Key required
    history: '/bills/history',
    beneficiaries: '/bills/beneficiaries',
    beneficiary: (id) => `/bills/beneficiaries/${id}`,
    schedules: '/bills/schedules', // GET list, POST create (PIN + Idempotency-Key)
    schedule: (id) => `/bills/schedules/${id}`, // DELETE
    schedulePause: (id) => `/bills/schedules/${id}/pause`,
    scheduleResume: (id) => `/bills/schedules/${id}/resume`,
    payment: (reference) => `/bills/${reference}`, // polling settles pending payments
  },
  kyc: {
    account: '/payments/safehaven/account', // GET -> {kyc_tier, account, required, verified, blocked, deadline, days_left}
    start: '/payments/safehaven/verify/start', // POST {type: 'bvn'|'nin', number} -> sends an OTP to the phone on record
    confirm: '/payments/safehaven/verify/confirm', // POST {type, number, otp} -> tier 2 + the customer's own account number
  },
  withdrawals: {
    banks: '/withdrawals/banks',
    limits: '/withdrawals/limits',
    resolve: '/withdrawals/resolve', // POST {bank_code, account_number} -> account holder name, shown as soon as the number is typed
    resolve: '/withdrawals/resolve', // POST {bank_code, account_number} -> account holder name, shown as soon as the number is typed
    quote: '/withdrawals/quote', // POST {bank_code, account_number, amount} -> verified account name + fee breakdown
    create: '/withdrawals/new', // POST same body + expected_total, Idempotency-Key required
    history: '/withdrawals/history',
    withdrawal: (reference) => `/withdrawals/${reference}`, // polling settles processing withdrawals
  },
  splits: {
    create: '/splits/new', // POST, Idempotency-Key required; nobody is charged until they pay their own share
    mine: '/splits/mine',
    split: (ref) => `/splits/${ref}`,
    contribute: (ref) => `/splits/${ref}/contribute`,
    takeBack: (ref) => `/splits/${ref}/take-back`,
    decline: (ref) => `/splits/${ref}/decline`,
    cover: (ref) => `/splits/${ref}/cover`, // organizer pays all unpaid shares
    cancel: (ref) => `/splits/${ref}/cancel`,
  },
  payments: {
    verifyFunding: '/payments/flutterwave/verify', // GET ?tx_ref&transaction_id (transaction_id optional), on return from Flutterwave checkout
    topups: '/payments/flutterwave/topups', // GET ?limit, the caller's recent top-ups (reference, amount, channel, status, created_at)
  },
  haven: {
    properties: '/haven/properties', // GET (public, live only; ?intent&category&q&city&min_price&max_price&bedrooms&sort=newest|price_asc|price_desc) / POST (signed in)
    property: (id) => `/haven/properties/${id}`, // GET / PATCH / DELETE (owner)
    mine: '/haven/mine',
    bookmarks: '/haven/bookmarks',
    bookmark: (id) => `/haven/properties/${id}/bookmark`, // POST / DELETE
    inspection: (id) => `/haven/properties/${id}/inspection`, // POST (signed in): emails the agent a request to view
    deposit: (id) => `/haven/properties/${id}/deposit`, // POST (signed in): pay the deposit into escrow. The server sets the amount (listing.deposit_amount; verified titles only)
    deposits: '/haven/deposits', // GET: deposits you paid and deposits on your listings
    depositRelease: (ref) => `/haven/deposits/${encodeURIComponent(ref)}/release`, // POST (payer): confirm, escrow pays the agent
    depositRefund: (ref) => `/haven/deposits/${encodeURIComponent(ref)}/refund`, // POST (agent any time; payer after the response window): money back to the payer
    photoUploadUrl: (id) => `/haven/properties/${id}/images/upload-url`, // POST { filename, content_type, size } (owner)
    photos: (id) => `/haven/properties/${id}/images`, // POST { key } after uploading (owner). Up to 10 photos per listing
    photo: (id, imageId) => `/haven/properties/${id}/images/${imageId}`, // DELETE (owner)
  },
  logistics: {
    me: '/logistics/me', // GET company, counts, couriers
    company: '/logistics/company', // PATCH {phone?, email?, webhook_url?, notify_email?, auto_assign_cheapest?}
    orders: '/logistics/orders', // GET ?status&q&source&limit&offset / POST (new order from the dashboard)
    order: (ref) => `/logistics/orders/${ref}`, // GET (with events)
    assign: (ref) => `/logistics/orders/${ref}/assign`, // POST {courier_id, tracking_number?, fee?}
    bulkAssign: '/logistics/orders/bulk-assign', // POST {references, courier_id}
    tracking: (ref) => `/logistics/orders/${ref}/tracking`, // POST {tracking_number}
    status: (ref) => `/logistics/orders/${ref}/status`, // POST {status, note?}
    poll: '/logistics/poll', // GET ?after=<latest order id> -> {latest_id, new[], new_unseen}
    quote: '/logistics/quote', // POST {state, city, weight_kg, service} -> {zone, options[]}
    couriers: '/logistics/couriers', // POST / PATCH /{id}
    pricing: '/logistics/pricing', // GET {zones, rates, couriers}
    zones: '/logistics/zones', // POST / PUT /{id} / DELETE /{id}
    rates: '/logistics/rates', // PUT {rates[]} bulk upsert
    customers: '/logistics/customers', // GET ?q
    keys: '/logistics/keys', // GET {keys, webhooks} / POST {label} -> {key} (shown once) / DELETE /{id}
    courier: (id) => `/logistics/couriers/${id}`, // PATCH / DELETE
    refreshOrder: (ref) => `/logistics/orders/${ref}/refresh`, // POST: ask the courier now
    refreshAll: '/logistics/track/refresh', // POST: check parcels on the road not checked in 10 min
  },
});
