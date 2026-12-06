// Phulera voxel world (Three.js r128, global THREE). Static village is one InstancedMesh.
const T = window.THREE;

export const LANDMARKS = {
  panchayat: { name: 'Panchayat Bhawan', x: 0, z: -14, h: 11, panel: 'institutions' },
  ec: { name: 'Election Commission', x: 9, z: -9, h: 4, panel: 'elections' },
  watertank: { name: 'Paani Tanki', x: 20, z: -16, h: 19, panel: 'protests' },
  temple: { name: 'Mandir', x: -19, z: -18, h: 14, panel: 'protests' },
  school: { name: 'Prathmik Vidyalaya', x: -25, z: 12, h: 7, panel: 'issues' },
  chai: { name: 'Chai Tapri', x: 10, z: 6, h: 5, panel: 'campaigns' },
  tubewell: { name: 'Tube Well', x: -6, z: 6, h: 4, panel: 'issues' },
  banyan: { name: 'Bargad ka Ped', x: -8, z: 22, h: 13, panel: 'parties' },
  fields: { name: 'Khet', x: 35, z: 22, h: 3, panel: 'issues' },
};
export const WARDS = {
  1: { x: -33, z: -3 }, 2: { x: -24, z: -36 }, 3: { x: 25, z: -36 },
  4: { x: -32, z: 30 }, 5: { x: 16, z: 22 }, 6: { x: 6, z: 36 },
};
const PROTEST_SPOTS = {
  panchayat: [0, -6], watertank: [20, -9], temple: [-19, -10], school: [-25, 19], chai: [10, 11],
  tubewell: [-6, 10], fields: [30, 14], banyan: [-8, 29],
};

const C = {
  grass: 0x9bbf5a, grass2: 0x8db04f, grass3: 0xa7c765, dirt: 0xc79a5e, dirt2: 0xb88a52,
  white: 0xf4efe2, blue: 0x2f6fb6, lblue: 0x8cc4e8, saffron: 0xf08a24, red: 0xc8452c, maroon: 0x8a2f24,
  wall: 0xe9d3a6, wall2: 0xd8b98a, roofBase: 0xa65a3a, wood: 0x7a4f2c, dwood: 0x5a3a20, leaf: 0x4f8a3a, leaf2: 0x3f7a32,
  wheat: 0xe2bb4f, crop: 0x6faa3c, grey: 0x8a8a8a, dgrey: 0x5c5c5c, yellow: 0xf2c84b, green: 0x2f8a4a, tin: 0xa7b1b8,
  gold: 0xe8b33a, cream: 0xfff3d6, water: 0x5aa8d8,
};

export class World {
  constructor(canvas, labelsEl) {
    this.canvas = canvas; this.labelsEl = labelsEl;
    this.voxels = []; // [x,y,z,color]
    this.wardRoofs = {}; // ward -> [instance indices]
    this.avatars = new Map(); this.labels = new Map();
    this.onPick = () => {}; this.onGround = () => {};
    this.dayLength = 8 * 60 * 1000;
    this.initThree();
    this.build();
    this.initControls();
    this.dynamic = { protests: new T.Group(), campaigns: new T.Group() };
    this.scene.add(this.dynamic.protests, this.dynamic.campaigns);
    this.booth = this.makeBooth(); this.booth.visible = false; this.scene.add(this.booth);
    for (const [k, l] of Object.entries(LANDMARKS)) this.addLabel('lm-' + k, l.name, 'landmark', new T.Vector3(l.x, l.h + 1.5, l.z));
    for (const [w, p] of Object.entries(WARDS)) this.addLabel('ward-' + w, 'WARD ' + w, 'landmark', new T.Vector3(p.x, 7.5, p.z));
    this.last = performance.now();
    requestAnimationFrame(t => this.loop(t));
  }

  // ------------------------------------------------------------ setup
  initThree() {
    const r = this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: false, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    r.shadowMap.enabled = true; r.shadowMap.type = T.PCFSoftShadowMap;
    this.scene = new T.Scene();
    this.scene.background = new T.Color(0xf3cf96);
    this.scene.fog = new T.Fog(0xf3cf96, 90, 190);
    this.camera = new T.PerspectiveCamera(32, 1, 1, 600);
    this.hemi = new T.HemisphereLight(0xfff1d0, 0x7a6a4a, 0.65); this.scene.add(this.hemi);
    const sun = this.sun = new T.DirectionalLight(0xffe2b0, 0.9);
    sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, near: 1, far: 260 });
    sun.shadow.bias = -0.0008;
    this.scene.add(sun, sun.target);
    this.raycaster = new T.Raycaster();
    this.ground = new T.Plane(new T.Vector3(0, 1, 0), 0);
    this.resize(); window.addEventListener('resize', () => this.resize());
  }
  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  v(x, y, z, c) { this.voxels.push([x, y, z, c]); return this.voxels.length - 1; }
  box(x, y, z, w, h, d, c, hollow = false) {
    const idx = [];
    for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) for (let k = 0; k < d; k++) {
      if (hollow && i > 0 && i < w - 1 && k > 0 && k < d - 1 && j < h - 1) continue;
      idx.push(this.v(x + i, y + j, z + k, typeof c === 'function' ? c(i, j, k) : c));
    }
    return idx;
  }

  build() {
    const rnd = mulberry(7);
    const N = 48;
    const isRoad = (x, z) => (z >= -1 && z <= 1) || (x >= -1 && x <= 1 && z > -10) || (z >= -9 && z <= -8 && x > -30 && x < 30)
      || (x >= -33 && x <= -32 && z > -36 && z < 30) || (x >= 24 && x <= 25 && z > -36 && z < 1) || (z >= 28 && z <= 29 && x > -32 && x < 8);
    const inField = (x, z) => (x >= 26 && x <= 44 && z >= 8 && z <= 40) || (x >= -46 && x <= -38 && z >= 36 && z <= 46) || (x >= -20 && x <= -8 && z >= 38 && z <= 46);
    // ground layer (y = -1, top face at 0)
    for (let x = -N; x < N; x++) for (let z = -N; z < N; z++) {
      let c;
      if (isRoad(x, z)) c = rnd() < 0.5 ? C.dirt : C.dirt2;
      else if (inField(x, z)) c = (x + z) % 2 === 0 ? 0x8a6a3a : 0x7d5f34;
      else { const r = rnd(); c = r < 0.33 ? C.grass : r < 0.66 ? C.grass2 : C.grass3; }
      this.v(x, -1, z, c);
    }
    // crops on fields (rows)
    for (let x = -N; x < N; x++) for (let z = -N; z < N; z++) {
      if (!inField(x, z) || z % 2) continue;
      const wheat = x > 0 ? (z % 4 === 0) : true;
      this.v(x, 0, z, wheat ? C.wheat : C.crop);
      if (rnd() < 0.5) this.v(x, 1, z, wheat ? 0xedcf6a : 0x7fbb48);
    }
    this.panchayat(); this.waterTank(); this.temple(); this.school(); this.chai(); this.tubeWell(); this.banyan(-8, 22);
    // EC desk under an awning in front of the Panchayat
    this.box(7, 0, -10, 4, 1, 2, C.wood); this.box(7, 1, -10, 4, 1, 1, C.white); this.v(8, 1, -9, C.blue);
    // ward houses
    for (const [w, p] of Object.entries(WARDS)) {
      this.wardRoofs[w] = [];
      for (const [ox, oz] of [[-6, -4], [3, -5], [-2, 3]]) this.house(p.x + ox, p.z + oz, w, rnd);
    }
    // scattered trees & haystacks
    for (let i = 0; i < 40; i++) {
      const x = Math.floor(rnd() * 92 - 46), z = Math.floor(rnd() * 92 - 46);
      if (isRoad(x, z) || inField(x, z) || this.nearLandmark(x, z)) continue;
      if (rnd() < 0.75) this.tree(x, z, rnd); else this.box(x, 0, z, 2, 2, 2, C.wheat);
    }
    this.flush();
  }
  nearLandmark(x, z) {
    for (const l of Object.values(LANDMARKS)) if (Math.abs(l.x - x) < 9 && Math.abs(l.z - z) < 9) return true;
    for (const w of Object.values(WARDS)) if (Math.abs(w.x - x) < 10 && Math.abs(w.z - z) < 10) return true;
    return false;
  }
  panchayat() {
    const x0 = -7, z0 = -19, W = 14, D = 8, H = 7;
    this.box(x0 - 1, 0, z0 - 1, W + 2, 1, D + 2, C.grey); // plinth
    this.box(x0, 1, z0, W, H, D, (i, j, k) => (j === 3 ? C.blue : j === H - 1 ? C.blue : C.white), true);
    for (const wx of [1, 4, 9, 12]) { this.v(x0 + wx, 3, z0 + D - 1, C.lblue); this.v(x0 + wx, 4, z0 + D - 1, C.lblue); }
    this.box(x0 + 6, 1, z0 + D - 1, 2, 4, 1, C.blue); // door
    this.box(x0, H + 1, z0, W, 1, D, C.white); // roof
    for (let i = 0; i < W; i += 2) { this.v(x0 + i, H + 2, z0, C.blue); this.v(x0 + i, H + 2, z0 + D - 1, C.blue); }
    // verandah pillars
    for (const px of [0, 4, 9, 13]) this.box(x0 + px, 1, z0 + D, 1, 4, 1, C.white);
    this.box(x0, 5, z0 + D, W, 1, 2, C.blue);
    // flag pole + tricolour
    this.box(x0 + W + 1, 0, z0 + D + 1, 1, 10, 1, C.grey);
    this.box(x0 + W + 2, 9, z0 + D + 1, 3, 1, 1, C.saffron); this.box(x0 + W + 2, 8, z0 + D + 1, 3, 1, 1, C.white); this.box(x0 + W + 2, 7, z0 + D + 1, 3, 1, 1, C.green);
  }
  waterTank() {
    const cx = 20, cz = -16;
    for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) this.box(cx + dx, 0, cz + dz, 1, 13, 1, C.grey);
    this.box(cx - 2, 6, cz - 2, 5, 1, 1, C.dgrey); this.box(cx - 2, 6, cz + 2, 5, 1, 1, C.dgrey);
    for (let y = 0; y < 13; y++) if (y % 2 === 0) this.v(cx + 3, y, cz, C.dgrey); // ladder
    for (let y = 13; y < 18; y++) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
      if (dx * dx + dz * dz > 11) continue;
      if (Math.abs(dx) < 3 && Math.abs(dz) < 3 && dx * dx + dz * dz < 5 && y < 17) continue;
      this.v(cx + dx, y, cz + dz, y === 15 ? C.blue : C.white);
    }
    this.box(cx - 1, 18, cz - 1, 3, 1, 3, C.white);
  }
  temple() {
    const cx = -19, cz = -18;
    this.box(cx - 4, 0, cz - 4, 9, 1, 9, C.cream);
    this.box(cx - 3, 1, cz - 3, 7, 4, 7, C.saffron, true);
    this.box(cx - 1, 1, cz + 3, 3, 3, 1, C.maroon);
    for (let l = 0; l < 4; l++) this.box(cx - 2 + l, 5 + l * 2, cz - 2 + l, 5 - l * 2, 2, 5 - l * 2, l % 2 ? C.saffron : C.red);
    this.box(cx, 13, cz, 1, 2, 1, C.gold);
    this.v(cx + 1, 14, cz, C.saffron); this.v(cx + 2, 14, cz, C.saffron);
  }
  school() {
    const x0 = -32, z0 = 9;
    this.box(x0, 0, z0, 14, 5, 6, (i, j) => (j === 0 ? C.green : j === 4 ? C.green : C.yellow), true);
    for (let i = 1; i < 14; i += 3) this.v(x0 + i, 2, z0 + 5, C.lblue);
    this.box(x0 + 6, 1, z0 + 5, 2, 3, 1, C.wood);
    this.box(x0 - 1, 5, z0 - 1, 16, 1, 8, C.red);
    this.box(x0 + 2, 6, z0 + 2, 10, 1, 2, C.red);
    // playground swing
    this.box(x0 + 3, 0, z0 + 9, 1, 4, 1, C.dgrey); this.box(x0 + 7, 0, z0 + 9, 1, 4, 1, C.dgrey); this.box(x0 + 3, 4, z0 + 9, 5, 1, 1, C.dgrey); this.v(x0 + 5, 1, z0 + 9, C.wood);
  }
  chai() {
    const x0 = 7, z0 = 4;
    for (const [dx, dz] of [[0, 0], [5, 0], [0, 3], [5, 3]]) this.box(x0 + dx, 0, z0 + dz, 1, 4, 1, C.wood);
    this.box(x0 - 1, 4, z0 - 1, 8, 1, 6, C.tin);
    this.box(x0 + 1, 0, z0, 4, 2, 1, C.dwood); this.v(x0 + 2, 2, z0, C.dgrey); this.v(x0 + 3, 2, z0, C.saffron);
    this.box(x0, 0, z0 + 6, 6, 1, 1, C.wood); // bench
  }
  tubeWell() {
    const x = -6, z = 6;
    this.box(x - 1, 0, z - 1, 3, 1, 3, C.grey); this.box(x, 1, z, 1, 3, 1, C.dgrey); this.v(x + 1, 3, z, C.dgrey); this.v(x + 2, 3, z, C.dgrey); this.v(x - 1, 2, z, C.dgrey);
  }
  banyan(cx, cz) {
    this.box(cx - 1, 0, cz - 1, 3, 7, 3, C.dwood);
    this.box(cx - 3, 0, cz - 3, 7, 1, 7, C.cream); // chabutra
    for (let y = 7; y < 13; y++) for (let dx = -7; dx <= 7; dx++) for (let dz = -7; dz <= 7; dz++) {
      const r = dx * dx + dz * dz + (y - 9) * (y - 9) * 2.2;
      if (r < 52 && (r > 30 || y === 12 || y === 7)) this.v(cx + dx, y, cz + dz, (dx + dz + y) % 3 ? C.leaf : C.leaf2);
    }
    for (const [dx, dz] of [[-5, 2], [4, -4], [5, 4], [-3, -5]]) this.box(cx + dx, 3, cz + dz, 1, 4, 1, C.wood); // aerial roots
  }
  tree(x, z, rnd) {
    const h = 3 + Math.floor(rnd() * 3);
    this.box(x, 0, z, 1, h, 1, C.wood);
    this.box(x - 1, h, z - 1, 3, 2, 3, rnd() < 0.5 ? C.leaf : C.leaf2); this.v(x, h + 2, z, C.leaf);
  }
  house(x, z, ward, rnd) {
    const w = 5, d = 4, h = 3 + (rnd() < 0.4 ? 1 : 0);
    const wallC = rnd() < 0.5 ? C.wall : C.wall2;
    this.box(x, 0, z, w, h, d, wallC, true);
    this.v(x + 2, 0, z + d - 1, C.dwood); this.v(x + 2, 1, z + d - 1, C.dwood); this.v(x + 4, 1, z + d - 1, C.lblue);
    const roof = this.box(x - 1, h, z - 1, w + 2, 1, d + 2, C.roofBase);
    this.wardRoofs[ward].push(...roof);
  }
  flush() {
    const geo = new T.BoxGeometry(1, 1, 1);
    const mat = new T.MeshLambertMaterial({ color: 0xffffff });
    const mesh = this.mesh = new T.InstancedMesh(geo, mat, this.voxels.length);
    mesh.castShadow = true; mesh.receiveShadow = true;
    const m = new T.Matrix4(), col = new T.Color();
    const rnd = mulberry(3);
    this.voxels.forEach(([x, y, z, c], i) => {
      m.makeTranslation(x + 0.5, y + 0.5, z + 0.5); mesh.setMatrixAt(i, m);
      col.setHex(c).multiplyScalar(0.94 + rnd() * 0.1); mesh.setColorAt(i, col);
    });
    mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
    this.scene.add(mesh);
    // invisible pick volumes for landmarks
    this.pickables = [];
    const inv = new T.MeshBasicMaterial({ visible: false });
    for (const [k, l] of Object.entries(LANDMARKS)) {
      const size = k === 'fields' ? [18, 3, 30] : k === 'ec' ? [5, 4, 4] : [12, l.h, 12];
      const b = new T.Mesh(new T.BoxGeometry(...size), inv);
      b.position.set(l.x, size[1] / 2, l.z); b.userData.landmark = k; this.scene.add(b); this.pickables.push(b);
    }
    for (const [w, p] of Object.entries(WARDS)) {
      const b = new T.Mesh(new T.BoxGeometry(14, 5, 14), inv); b.position.set(p.x, 2.5, p.z); b.userData.ward = +w; this.scene.add(b); this.pickables.push(b);
    }
  }

  // ------------------------------------------------------------ dynamic layers
  setWardColors(map) { // ward -> hex color or null
    const col = new T.Color();
    for (const [w, idxs] of Object.entries(this.wardRoofs)) {
      col.set(map[w] || C.roofBase);
      idxs.forEach((i, n) => { const c2 = col.clone().multiplyScalar(n % 3 === 0 ? 0.9 : 1); this.mesh.setColorAt(i, c2); });
    }
    this.mesh.instanceColor.needsUpdate = true;
  }
  makePerson(color, scale = 1) {
    const g = new T.Group();
    const mat = c => new T.MeshLambertMaterial({ color: c });
    const body = new T.Mesh(new T.BoxGeometry(0.8, 1.1, 0.5), mat(color)); body.position.y = 1.15;
    const head = new T.Mesh(new T.BoxGeometry(0.6, 0.6, 0.6), mat(0xc68a5a)); head.position.y = 2.0;
    const hair = new T.Mesh(new T.BoxGeometry(0.62, 0.18, 0.62), mat(0x2a1a10)); hair.position.y = 2.3;
    const legs = new T.Mesh(new T.BoxGeometry(0.7, 0.6, 0.45), mat(0x3a3350)); legs.position.y = 0.3;
    for (const p of [body, head, legs, hair]) { p.castShadow = true; g.add(p); }
    g.scale.setScalar(scale); g.userData.body = body;
    return g;
  }
  makeFlag(color, h = 4) {
    const g = new T.Group();
    const pole = new T.Mesh(new T.BoxGeometry(0.15, h, 0.15), new T.MeshLambertMaterial({ color: 0x5a3a20 })); pole.position.y = h / 2;
    const flag = new T.Mesh(new T.BoxGeometry(1.4, 0.9, 0.08), new T.MeshLambertMaterial({ color })); flag.position.set(0.75, h - 0.5, 0);
    pole.castShadow = flag.castShadow = true; g.add(pole, flag); g.userData.flag = flag;
    return g;
  }
  makeBooth() {
    const g = new T.Group();
    const m = c => new T.MeshLambertMaterial({ color: c });
    const top = new T.Mesh(new T.BoxGeometry(6, 0.4, 4), m(C.blue)); top.position.y = 3.2;
    for (const [x, z] of [[-2.8, -1.8], [2.8, -1.8], [-2.8, 1.8], [2.8, 1.8]]) { const p = new T.Mesh(new T.BoxGeometry(0.25, 3.2, 0.25), m(C.white)); p.position.set(x, 1.6, z); g.add(p); }
    const boxm = new T.Mesh(new T.BoxGeometry(1.2, 1.2, 1.2), m(0xd8d8d8)); boxm.position.y = 0.6;
    const slot = new T.Mesh(new T.BoxGeometry(0.6, 0.1, 0.2), m(0x222222)); slot.position.y = 1.22;
    const screen = new T.Mesh(new T.BoxGeometry(1.8, 1.6, 0.2), m(0xe0c070)); screen.position.set(-1.6, 1.1, -1);
    g.add(top, boxm, slot, screen); g.traverse(o => { if (o.isMesh) o.castShadow = true; });
    g.position.set(-12, 0, -5);
    return g;
  }
  setElection(election) {
    this.booth.visible = !!election;
    if (election) this.addLabel('booth', election.phase === 'polling' ? '🗳️ POLLING BOOTH — OPEN' : '🗳️ POLLING BOOTH', 'landmark', new T.Vector3(-12, 5, -5));
    else this.removeLabel('booth');
  }
  setProtests(protests, issues) {
    const grp = this.dynamic.protests;
    grp.clear(); [...this.labels.keys()].filter(k => k.startsWith('pr-')).forEach(k => this.removeLabel(k));
    const active = Object.values(protests).filter(p => p.status === 'active');
    for (const pr of active) {
      const [px, pz] = PROTEST_SPOTS[pr.location] || [0, 0];
      const n = Math.min(24, pr.participants.length + 2);
      for (let i = 0; i < n; i++) {
        const a = i * 2.39996, r = 0.9 * Math.sqrt(i + 1);
        const person = this.makePerson([0xd9572b, 0xe8b33a, 0x2f7d6d, 0xf4efe2, 0x8a2f24][i % 5], 0.8);
        person.position.set(px + Math.cos(a) * r, 0, pz + Math.sin(a) * r);
        person.rotation.y = Math.atan2(-(person.position.x - px), -(person.position.z - pz)) + Math.PI;
        person.userData.bob = Math.random() * 6; grp.add(person);
        if (i % 3 === 0) { const f = this.makeFlag(i % 2 ? 0xd9572b : 0xf4efe2, 3.2); f.position.copy(person.position).add(new T.Vector3(0.4, 0, 0)); f.userData.wave = Math.random() * 6; grp.add(f); }
      }
      const iss = issues[pr.issueId];
      this.addLabel('pr-' + pr.id, `✊ ${pr.participants.length} · ${iss ? iss.title : 'protest'}`, 'protest', new T.Vector3(px, 4.6, pz));
    }
  }
  setCampaigns(campaigns, parties, now) {
    const grp = this.dynamic.campaigns; grp.clear();
    const perWard = {};
    for (const c of Object.values(campaigns)) {
      if (c.endsAt < now || !parties[c.partyId]) continue;
      const k = perWard[c.ward] = (perWard[c.ward] || 0) + 1;
      const w = WARDS[c.ward]; if (!w) continue;
      for (let i = 0; i < 3; i++) {
        const f = this.makeFlag(new T.Color(parties[c.partyId].color).getHex(), 4.5);
        const a = (k * 1.3 + i * 2.1);
        f.position.set(w.x + Math.cos(a) * 8, 0, w.z + Math.sin(a) * 8); f.userData.wave = i;
        grp.add(f);
      }
    }
  }
  // avatars: list of {key, id, x, z, name, color, me}
  setAvatars(list) {
    const seen = new Set();
    for (const a of list) {
      seen.add(a.key);
      let av = this.avatars.get(a.key);
      if (!av) {
        av = { obj: this.makePerson(a.color || '#d9572b'), tx: a.x, tz: a.z };
        av.obj.position.set(a.x, 0, a.z); this.scene.add(av.obj); this.avatars.set(a.key, av);
      }
      av.tx = a.x; av.tz = a.z;
      if (av.color !== a.color && a.color) { av.color = a.color; av.obj.userData.body.material.color.set(a.color); }
      this.addLabel('av-' + a.key, a.name, a.me ? 'me' : '', null, av.obj);
    }
    for (const [k, av] of this.avatars) if (!seen.has(k)) { this.scene.remove(av.obj); this.avatars.delete(k); this.removeLabel('av-' + k); }
  }

  // ------------------------------------------------------------ labels
  addLabel(key, text, cls, pos, follow) {
    let l = this.labels.get(key);
    if (!l) { const el = document.createElement('div'); el.className = 'lbl ' + (cls || ''); this.labelsEl.appendChild(el); l = { el }; this.labels.set(key, l); }
    if (l.text !== text) { l.el.textContent = text; l.text = text; }
    l.el.className = 'lbl ' + (cls || '');
    l.pos = pos; l.follow = follow;
  }
  removeLabel(key) { const l = this.labels.get(key); if (l) { l.el.remove(); this.labels.delete(key); } }
  updateLabels() {
    const w = window.innerWidth, h = window.innerHeight, v = new T.Vector3();
    for (const l of this.labels.values()) {
      if (l.follow) v.copy(l.follow.position).setY(3.2); else v.copy(l.pos);
      v.project(this.camera);
      const dist = l.follow ? l.follow.position.distanceTo(this.camera.position) : l.pos.distanceTo(this.camera.position);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1 || dist > 170) { l.el.style.display = 'none'; continue; }
      l.el.style.display = '';
      l.el.style.left = ((v.x + 1) / 2 * w).toFixed(1) + 'px';
      l.el.style.top = ((1 - v.y) / 2 * h).toFixed(1) + 'px';
    }
  }

  // ------------------------------------------------------------ camera controls
  initControls() {
    this.target = new T.Vector3(0, 0, 2); this.theta = Math.PI / 4; this.phi = 0.95; this.radius = 120;
    let down = null;
    const el = this.canvas;
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, btn: e.button, shift: e.shiftKey, moved: 0 }; el.setPointerCapture(e.pointerId); });
    el.addEventListener('pointermove', e => {
      if (!down) return;
      const dx = e.clientX - down.lx, dy = e.clientY - down.ly; down.lx = e.clientX; down.ly = e.clientY;
      down.moved += Math.abs(dx) + Math.abs(dy);
      if (down.moved < 5) return;
      if (down.btn === 2 || down.btn === 1 || down.shift) {
        const s = this.radius / 600;
        const fwd = new T.Vector3(-Math.sin(this.theta), 0, -Math.cos(this.theta)), right = new T.Vector3(Math.cos(this.theta), 0, -Math.sin(this.theta));
        this.target.addScaledVector(right, -dx * s).addScaledVector(fwd, dy * s);
        this.target.x = Math.max(-50, Math.min(50, this.target.x)); this.target.z = Math.max(-50, Math.min(50, this.target.z));
      } else { this.theta -= dx * 0.006; this.phi = Math.max(0.35, Math.min(1.35, this.phi - dy * 0.005)); }
    });
    el.addEventListener('pointerup', e => {
      if (down && down.moved < 5 && down.btn === 0) this.click(e.clientX, e.clientY);
      down = null;
    });
    el.addEventListener('wheel', e => { e.preventDefault(); this.radius = Math.max(25, Math.min(200, this.radius * (1 + Math.sign(e.deltaY) * 0.1))); }, { passive: false });
  }
  click(cx, cy) {
    const ndc = new T.Vector2(cx / window.innerWidth * 2 - 1, -(cy / window.innerHeight) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObjects(this.pickables, false)[0];
    if (hit) { this.onPick(hit.object.userData); }
    const p = new T.Vector3();
    if (this.raycaster.ray.intersectPlane(this.ground, p)) this.onGround(Math.max(-46, Math.min(46, p.x)), Math.max(-46, Math.min(46, p.z)), !!hit);
  }
  focus(x, z) { this.target.set(x, 0, z); }

  // ------------------------------------------------------------ loop
  loop(t) {
    const dt = Math.min(0.1, (t - this.last) / 1000); this.last = t;
    // day / night
    const day = ((Date.now() % this.dayLength) / this.dayLength); // 0 = 06:00
    this.timeOfDay = day;
    const ang = day * Math.PI * 2;
    const elev = Math.sin(ang); // >0 day
    const light = Math.max(0, elev);
    this.sun.position.set(Math.cos(ang) * 90, Math.max(12, elev * 110), 40);
    this.sun.intensity = 0.15 + light * 0.85;
    this.hemi.intensity = 0.35 + light * 0.4;
    const dayC = new T.Color(0xf3cf96), duskC = new T.Color(0xe8875a), nightC = new T.Color(0x29304f);
    const sky = elev > 0.25 ? dayC : elev > -0.05 ? duskC.clone().lerp(dayC, Math.max(0, (elev + 0.05) / 0.3)) : nightC.clone().lerp(duskC, Math.max(0, (elev + 0.4) / 0.35));
    this.scene.background.copy(sky); this.scene.fog.color.copy(sky);
    this.sun.color.set(elev < 0.2 ? 0xffb37a : 0xffe2b0);
    // camera
    const c = this.camera;
    c.position.set(this.target.x + this.radius * Math.sin(this.phi) * Math.sin(this.theta), this.radius * Math.cos(this.phi), this.target.z + this.radius * Math.sin(this.phi) * Math.cos(this.theta));
    c.lookAt(this.target);
    // avatars walk
    for (const av of this.avatars.values()) {
      const o = av.obj, dx = av.tx - o.position.x, dz = av.tz - o.position.z, d = Math.hypot(dx, dz);
      if (d > 0.05) {
        const step = Math.min(d, 7 * dt);
        o.position.x += dx / d * step; o.position.z += dz / d * step; o.rotation.y = Math.atan2(dx, dz);
        o.position.y = Math.abs(Math.sin(t / 90)) * 0.25;
      } else o.position.y = 0;
    }
    const s = t / 1000;
    this.dynamic.protests.children.forEach(o => { if (o.userData.bob !== undefined) o.position.y = Math.max(0, Math.sin(s * 6 + o.userData.bob)) * 0.35; if (o.userData.wave !== undefined) o.userData.flag.rotation.y = Math.sin(s * 3 + o.userData.wave) * 0.4; });
    this.dynamic.campaigns.children.forEach(o => { o.userData.flag.rotation.y = Math.sin(s * 2 + o.userData.wave) * 0.3; });
    this.renderer.render(this.scene, c);
    this.updateLabels();
    requestAnimationFrame(tt => this.loop(tt));
  }
}

function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
