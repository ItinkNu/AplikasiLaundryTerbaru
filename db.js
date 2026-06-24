// ══════════════════════════════════════════════════════
//  db.js  —  IndexedDB wrapper untuk Laundri Pro PWA
// ══════════════════════════════════════════════════════

const DB_NAME = 'LaundriProDB';
const DB_VERSION = 1;
const STORES = { ORDERS: 'orders', CUSTOMERS: 'customers', SERVICES: 'services', SETTINGS: 'settings' };

let _db = null;

function openDB() {
  return new Promise((resolve, reject) => {
    if (_db) return resolve(_db);
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = e => {
      const db = e.target.result;

      // Orders
      if (!db.objectStoreNames.contains(STORES.ORDERS)) {
        const os = db.createObjectStore(STORES.ORDERS, { keyPath: 'id' });
        os.createIndex('status', 'status', { unique: false });
        os.createIndex('date', 'date', { unique: false });
        os.createIndex('phone', 'phone', { unique: false });
      }
      // Customers
      if (!db.objectStoreNames.contains(STORES.CUSTOMERS)) {
        const cs = db.createObjectStore(STORES.CUSTOMERS, { keyPath: 'id' });
        cs.createIndex('phone', 'phone', { unique: true });
      }
      // Services
      if (!db.objectStoreNames.contains(STORES.SERVICES)) {
        db.createObjectStore(STORES.SERVICES, { keyPath: 'id' });
      }
      // Settings (key-value)
      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
      }
    };

    req.onsuccess = e => { _db = e.target.result; resolve(_db); };
    req.onerror = e => reject(e.target.error);
  });
}

// ── Generic helpers ────────────────────────────────────
async function dbGetAll(store) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function dbGet(store, key) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function dbPut(store, value) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).put(value);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function dbDelete(store, key) {
  const db = await openDB();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).delete(key);
    req.onsuccess = () => res(true);
    req.onerror = () => rej(req.error);
  });
}

// ── Counter (auto-increment by date) ──────────────────
async function getNextCounter(name) {
  const rec = await dbGet(STORES.SETTINGS, name);
  const next = (rec ? parseInt(rec.value) : 0) + 1;
  await dbPut(STORES.SETTINGS, { key: name, value: next });
  return next;
}

// ── SETTINGS ──────────────────────────────────────────
const DB = {
  async getSettings() {
    const rows = await dbGetAll(STORES.SETTINGS);
    const s = {};
    rows.forEach(r => { s[r.key] = r.value; });
    return s;
  },
  async saveSetting(key, value) {
    await dbPut(STORES.SETTINGS, { key, value });
  },
  async saveSettings(obj) {
    for (const [k, v] of Object.entries(obj)) await dbPut(STORES.SETTINGS, { key: k, value: v });
  },

  // ── SERVICES ────────────────────────────────────────
  async getServices(activeOnly = true) {
    const all = await dbGetAll(STORES.SERVICES);
    return activeOnly ? all.filter(s => s.active !== false) : all;
  },
  async saveService(svc) {
    if (!svc.id) {
      const n = await getNextCounter('svc_counter');
      svc.id = 'SVC' + String(n).padStart(3, '0');
    }
    await dbPut(STORES.SERVICES, svc);
    return svc.id;
  },
  async deleteService(id) { await dbDelete(STORES.SERVICES, id); },

  // ── CUSTOMERS ───────────────────────────────────────
  async getCustomers() {
    const all = await dbGetAll(STORES.CUSTOMERS);
    return all.sort((a, b) => (b.joinDate || '').localeCompare(a.joinDate || ''));
  },
  async getCustomerByPhone(phone) {
    const all = await dbGetAll(STORES.CUSTOMERS);
    return all.find(c => c.phone === phone) || null;
  },
  async saveCustomer(cust) {
    // Check duplicate phone
    const existing = await this.getCustomerByPhone(cust.phone);
    if (existing && existing.id !== cust.id) return { success: false, message: 'Nomor telepon sudah terdaftar!' };
    if (!cust.id) {
      const n = await getNextCounter('cust_counter');
      cust.id = 'CUST' + String(n).padStart(4, '0');
      cust.joinDate = nowDate();
      cust.totalOrders = 0;
    }
    await dbPut(STORES.CUSTOMERS, cust);
    return { success: true, id: cust.id };
  },

  // ── ORDERS ──────────────────────────────────────────
  async getOrders(filter = {}) {
    let all = await dbGetAll(STORES.ORDERS);
    all.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (filter.status) all = all.filter(o => o.status === filter.status);
    if (filter.search) {
      const q = filter.search.toLowerCase();
      all = all.filter(o =>
        (o.customerName || '').toLowerCase().includes(q) ||
        (o.id || '').toLowerCase().includes(q) ||
        (o.phone || '').includes(q)
      );
    }
    return all;
  },
  async getOrderById(id) { return await dbGet(STORES.ORDERS, id); },
  async saveOrder(order) {
    const n = await getNextCounter('order_counter');
    const dateStr = nowDate().replace(/\//g, '');
    order.id = 'ORD' + dateStr + String(n).padStart(3, '0');
    order.date = nowDateTime();
    order.status = 'Proses';
    order.sisa = order.total - (order.dp || 0);
    // Est. selesai +3 hari
    const finish = new Date(); finish.setDate(finish.getDate() + 3);
    order.finishDate = finish.toLocaleDateString('id-ID', { day:'2-digit', month:'2-digit', year:'numeric' }).replace(/\//g, '/');
    order.pickupDate = '';
    await dbPut(STORES.ORDERS, order);
    // Update customer order count
    const cust = await this.getCustomerByPhone(order.phone);
    if (cust) { cust.totalOrders = (cust.totalOrders || 0) + 1; await dbPut(STORES.CUSTOMERS, cust); }
    else await this.saveCustomer({ name: order.customerName, phone: order.phone, address: order.address || '' });
    return { success: true, id: order.id };
  },
  async updateOrder(order) {
    order.sisa = order.total - (order.dp || 0);
    if (order.status === 'Diambil' && !order.pickupDate) order.pickupDate = nowDateTime();
    await dbPut(STORES.ORDERS, order);
    return { success: true };
  },
  async updateOrderStatus(id, status) {
    const order = await dbGet(STORES.ORDERS, id);
    if (!order) return { success: false };
    order.status = status;
    if (status === 'Selesai' && !order.finishedAt) order.finishedAt = nowDateTime();
    if (status === 'Diambil') order.pickupDate = nowDateTime();
    await dbPut(STORES.ORDERS, order);
    return { success: true };
  },
  async updatePayment(id, dp) {
    const order = await dbGet(STORES.ORDERS, id);
    if (!order) return { success: false };
    order.dp = dp;
    order.sisa = Math.max(0, order.total - dp);
    if (order.sisa <= 0) order.status = 'Selesai';
    await dbPut(STORES.ORDERS, order);
    return { success: true, sisa: order.sisa };
  },

  // ── DASHBOARD ───────────────────────────────────────
  async getDashboardData() {
    const orders = await dbGetAll(STORES.ORDERS);
    const customers = await dbGetAll(STORES.CUSTOMERS);
    const todayStr = nowDate();
    const thisMonth = todayStr.substring(3); // MM/YYYY

    let todayOrders = 0, todayRevenue = 0, pendingCount = 0, monthRevenue = 0;
    const dailyMap = {};

    orders.forEach(o => {
      const d = (o.date || '').substring(0, 10);
      const dp = parseFloat(o.dp) || 0;
      if (d === todayStr) { todayOrders++; todayRevenue += dp; }
      if (o.status === 'Proses') pendingCount++;
      if ((o.date || '').includes(thisMonth)) monthRevenue += dp;
      // Chart last 7 days
      for (let i = 6; i >= 0; i--) {
        const dd = new Date(); dd.setDate(dd.getDate() - i);
        const ds = dd.toLocaleDateString('id-ID', { day:'2-digit', month:'2-digit', year:'numeric' }).replace(/\//g, '/');
        if (d === ds) dailyMap[ds] = (dailyMap[ds] || 0) + dp;
      }
    });

    const chart = [];
    for (let i = 6; i >= 0; i--) {
      const dd = new Date(); dd.setDate(dd.getDate() - i);
      const ds = dd.toLocaleDateString('id-ID', { day:'2-digit', month:'2-digit', year:'numeric' }).replace(/\//g, '/');
      chart.push({ label: ds.substring(0, 5), value: dailyMap[ds] || 0 });
    }

    return { todayOrders, todayRevenue, pendingCount, monthRevenue, totalCustomers: customers.length, chart };
  },

  // ── SEED default data ────────────────────────────────
  async seedDefaults() {
    const svcs = await dbGetAll(STORES.SERVICES);
    if (svcs.length === 0) {
      const defaults = [
        { id:'SVC001', name:'Cuci + Setrika', price:7000, unit:'kg', desc:'Cuci dan setrika standar', active:true },
        { id:'SVC002', name:'Cuci Saja',      price:5000, unit:'kg', desc:'Cuci tanpa setrika',       active:true },
        { id:'SVC003', name:'Setrika Saja',   price:4000, unit:'kg', desc:'Setrika tanpa cuci',       active:true },
        { id:'SVC004', name:'Dry Cleaning',   price:25000,unit:'pcs',desc:'Dry cleaning profesional', active:true },
        { id:'SVC005', name:'Cuci Sepatu',    price:35000,unit:'pcs',desc:'Cuci sepatu lengkap',      active:true },
        { id:'SVC006', name:'Cuci Tas',       price:40000,unit:'pcs',desc:'Cuci tas fashion',         active:true },
        { id:'SVC007', name:'Express (1 Hari)',price:12000,unit:'kg',desc:'Layanan kilat 1 hari',    active:true },
      ];
      for (const s of defaults) await dbPut(STORES.SERVICES, s);
    }
    const sets = await dbGet(STORES.SETTINGS, 'nama_usaha');
    if (!sets) {
      await DB.saveSettings({
        nama_usaha: 'Laundri Pro',
        alamat: 'Jl. Contoh No. 1',
        telepon: '081234567890',
        whatsapp: '081234567890',
      });
    }
  },

  // ── EXPORT to CSV ────────────────────────────────────
  async exportOrdersCSV() {
    const orders = await dbGetAll(STORES.ORDERS);
    const header = 'ID,Tanggal,Pelanggan,Telepon,Alamat,Total,DP,Sisa,Status,Catatan,Selesai,Diambil\n';
    const rows = orders.map(o =>
      [o.id,o.date,o.customerName,o.phone,o.address,o.total,o.dp,o.sisa,
       o.status,o.notes||'',o.finishDate||'',o.pickupDate||'']
      .map(v => `"${String(v||'').replace(/"/g,'""')}"`)
      .join(',')
    ).join('\n');
    return header + rows;
  }
};

// ── Utils ──────────────────────────────────────────────
function nowDate() {
  return new Date().toLocaleDateString('id-ID', { day:'2-digit', month:'2-digit', year:'numeric' }).replace(/\//g, '/');
}
function nowDateTime() {
  const d = new Date();
  return d.toLocaleDateString('id-ID', { day:'2-digit', month:'2-digit', year:'numeric' }).replace(/\//g, '/') + ' ' +
    d.toLocaleTimeString('id-ID', { hour:'2-digit', minute:'2-digit' });
}
