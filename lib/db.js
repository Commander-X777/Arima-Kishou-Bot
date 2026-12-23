'use strict';
/**
 * lib/db.js — Base de datos local en JSON (sin servidor externo).
 * Guarda créditos, actividad, mutes, configuración por grupo e inventario.
 * Todo se guarda en ./data/db.json y sobrevive a reinicios.
 */
const fs = require('fs');
const path = require('path');

function emptyDB() {
  return {
    usuarios: {},   // jid -> { creditos, ultimoDiario, ultimaRuleta, ultimaGanancia, apodo, titulo, items:[{tipo, expira}], escudos }
    grupos: {},     // groupJid -> { antilink:bool, bienvenida:bool, despedida:bool, mutes:{jid:expiraTs}, actividad:{jid:{n, ultimo}} }
    bienvenidos: {},// groupJid -> { jid: true } para no repetir bienvenida
    banco: {},      // jid -> { deposito, ultimaRecompensa(trabajo), ultimoDelito, ultimoPesca, ultimoMinado }
    perfiles: {},   // jid -> { descripcion, nacimiento, genero, nivel, xp, mensajes, casadoCon, casadoDesde }
    gacha: {},      // jid -> { cooldown, votos, waifus: { nombre: {cantidad, valor} } }
    advertencias: {}, // groupJid -> { userJid: [timestamps] }
    packs: {},      // packId -> { nombre, autor, stickers: [base64 webp...] }
    votos: {},      // groupJid -> { [votoId]: {autor, si:[], no:[], expira} }
  };
}

class DB {
  constructor(file) {
    this.file = file;
    this.dir = path.dirname(file);
    this.data = emptyDB();
    this._saveTimer = null;
    this._dirty = false;
    this.load();
    // Guardado automático cada 15 segundos si hubo cambios (evita escribir en cada mensaje)
    this._autoSave = setInterval(() => {
      if (this._dirty) this.flush();
    }, 15000);
    if (this._autoSave.unref) this._autoSave.unref();
  }

  load() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (fs.existsSync(this.file)) {
        const raw = fs.readFileSync(this.file, 'utf8');
        const parsed = JSON.parse(raw);
        this.data = Object.assign(emptyDB(), parsed);
        if (!this.data.usuarios) this.data.usuarios = {};
        if (!this.data.grupos) this.data.grupos = {};
        if (!this.data.bienvenidos) this.data.bienvenidos = {};
        if (!this.data.banco) this.data.banco = {};
        if (!this.data.perfiles) this.data.perfiles = {};
        if (!this.data.gacha) this.data.gacha = {};
        if (!this.data.advertencias) this.data.advertencias = {};
        if (!this.data.packs) this.data.packs = {};
        if (!this.data.votos) this.data.votos = {};
      } else {
        this.flush();
      }
    } catch (e) {
      console.error('⚠️  No se pudo leer la base de datos, se crea una nueva:', e.message);
      this.data = emptyDB();
      this.flush();
    }
  }

  flush() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
      this._dirty = false;
    } catch (e) {
      console.error('⚠️  Error al guardar la base de datos:', e.message);
    }
  }

  // Guardado diferido: marca cambios y escribe como máximo cada 3 segundos.
  // Los cambios importantes (compras, mutes, premios) usan saveNow().
  save() {
    this._dirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flush();
    }, 3000);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  saveNow() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    this.flush();
  }

  // ---------- Usuarios ----------
  getUser(jid, startingCredits = 100) {
    if (!this.data.usuarios[jid]) {
      this.data.usuarios[jid] = {
        creditos: startingCredits,
        ultimoDiario: 0,
        ultimaRuleta: 0,
        ultimaGanancia: 0,
        apodo: '',
        titulo: '',
        items: [], // { tipo, expira } expira = timestamp ms o 0 = permanente
        escudos: 0,
      };
      this.save();
    }
    return this.data.usuarios[jid];
  }

  // ---------- Banco ----------
  getBanco(jid) {
    if (!this.data.banco[jid]) {
      this.data.banco[jid] = { deposito: 0, ultimaRecompensa: 0, ultimoDelito: 0, ultimoPesca: 0, ultimoMinado: 0 };
    }
    return this.data.banco[jid];
  }

  // ---------- Perfiles / niveles ----------
  getPerfil(jid) {
    if (!this.data.perfiles[jid]) {
      this.data.perfiles[jid] = {
        descripcion: '', nacimiento: '', genero: '',
        nivel: 1, xp: 0, mensajes: 0,
        casadoCon: '', casadoDesde: 0,
      };
    }
    const p = this.data.perfiles[jid];
    if (typeof p.nivel !== 'number') p.nivel = 1;
    if (typeof p.xp !== 'number') p.xp = 0;
    if (typeof p.mensajes !== 'number') p.mensajes = 0;
    return p;
  }

  // Suma XP y sube de nivel si toca. Devuelve { subio, nivel }.
  sumarXP(jid, cantidad) {
    const p = this.getPerfil(jid);
    p.xp += cantidad;
    p.mensajes += 1;
    const necesario = p.nivel * 100;
    let subio = false;
    if (p.xp >= necesario) {
      p.nivel += 1;
      p.xp -= necesario;
      subio = true;
    }
    this._dirty = true;
    return { subio, nivel: p.nivel };
  }

  // ---------- Gacha ----------
  getGacha(jid) {
    if (!this.data.gacha[jid]) {
      this.data.gacha[jid] = { cooldown: 0, votos: 0, waifus: {} };
    }
    return this.data.gacha[jid];
  }

  // ---------- Advertencias ----------
  getWarns(groupJid, userJid) {
    if (!this.data.advertencias[groupJid]) this.data.advertencias[groupJid] = {};
    if (!this.data.advertencias[groupJid][userJid]) this.data.advertencias[groupJid][userJid] = [];
    return this.data.advertencias[groupJid][userJid];
  }

  // ---------- Packs de stickers ----------
  getPack(packId) {
    return this.data.packs[packId] || null;
  }

  // ---------- Votos ----------
  getVotosGrupo(groupJid) {
    if (!this.data.votos[groupJid]) this.data.votos[groupJid] = {};
    return this.data.votos[groupJid];
  }

  hasItem(jid, tipo) {
    const u = this.getUser(jid);
    const now = Date.now();
    // Limpia expirados
    u.items = u.items.filter((it) => !it.expira || it.expira > now);
    return u.items.some((it) => it.tipo === tipo);
  }

  // ---------- Grupos ----------
  getGroup(jid) {
    if (!this.data.grupos[jid]) {
      this.data.grupos[jid] = {
        antilink: false,
        bienvenida: true,
        despedida: true,
        mutes: {},
        actividad: {},
      };
      this.save();
    }
    const g = this.data.grupos[jid];
    if (typeof g.antilink !== 'boolean') g.antilink = false;
    if (typeof g.bienvenida !== 'boolean') g.bienvenida = true;
    if (typeof g.despedida !== 'boolean') g.despedida = true;
    if (!g.mutes) g.mutes = {};
    if (!g.actividad) g.actividad = {};
    return g;
  }

  registrarActividad(groupJid, userJid) {
    const g = this.getGroup(groupJid);
    if (!g.actividad[userJid]) g.actividad[userJid] = { n: 0, ultimo: 0 };
    g.actividad[userJid].n += 1;
    g.actividad[userJid].ultimo = Date.now();
    // No guarda en cada mensaje: el guardado diferido lo hace solo.
    this._dirty = true;
  }

  // ---------- Mutes ----------
  mutear(groupJid, userJid, minutos) {
    const g = this.getGroup(groupJid);
    const expira = minutos > 0 ? Date.now() + minutos * 60 * 1000 : 0; // 0 = permanente
    g.mutes[userJid] = expira;
    this.saveNow();
    return expira;
  }

  desmutear(groupJid, userJid) {
    const g = this.getGroup(groupJid);
    delete g.mutes[userJid];
    this.saveNow();
  }

  muteInfo(groupJid, userJid) {
    const g = this.getGroup(groupJid);
    if (!(userJid in g.mutes)) return null;
    const expira = g.mutes[userJid];
    if (expira && expira <= Date.now()) {
      delete g.mutes[userJid];
      this._dirty = true;
      return null;
    }
    return expira;
  }

  // ---------- Bienvenidos ----------
  yaFueSaludado(groupJid, userJid) {
    if (!this.data.bienvenidos[groupJid]) this.data.bienvenidos[groupJid] = {};
    return !!this.data.bienvenidos[groupJid][userJid];
  }

  marcarSaludado(groupJid, userJid) {
    if (!this.data.bienvenidos[groupJid]) this.data.bienvenidos[groupJid] = {};
    this.data.bienvenidos[groupJid][userJid] = true;
    this._dirty = true;
  }
}

module.exports = DB;
