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
  };
}

class DB {
  constructor(file) {
    this.file = file;
    this.dir = path.dirname(file);
    this.data = emptyDB();
    this.load();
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
      } else {
        this.save();
      }
    } catch (e) {
      console.error('⚠️  No se pudo leer la base de datos, se crea una nueva:', e.message);
      this.data = emptyDB();
      this.save();
    }
  }

  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('⚠️  Error al guardar la base de datos:', e.message);
    }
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
  }

  // ---------- Mutes ----------
  mutear(groupJid, userJid, minutos) {
    const g = this.getGroup(groupJid);
    const expira = minutos > 0 ? Date.now() + minutos * 60 * 1000 : 0; // 0 = permanente
    g.mutes[userJid] = expira;
    this.save();
    return expira;
  }

  desmutear(groupJid, userJid) {
    const g = this.getGroup(groupJid);
    delete g.mutes[userJid];
    this.save();
  }

  muteInfo(groupJid, userJid) {
    const g = this.getGroup(groupJid);
    if (!(userJid in g.mutes)) return null;
    const expira = g.mutes[userJid];
    if (expira && expira <= Date.now()) {
      delete g.mutes[userJid];
      this.save();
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
    this.save();
  }
}

module.exports = DB;
