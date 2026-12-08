/* GROUPES — bibliothèque commune des outils FIDAL Notaires
 *
 * Arbitrages de JFD (08/12/2026, vocal) :
 *  - FUSION, MARTEAU et VITIS fabriquent leurs groupes (unités foncières)
 *    avec UN SEUL moteur : celui-ci. Une règle corrigée ici l'est pour les
 *    trois outils à la fois ;
 *  - c'est une BIBLIOTHÈQUE et non une application : ce fichier unique, servi
 *    par le dépôt FIDAL-NOTAIRES/groupes (Vercel), chargé par chaque outil au
 *    démarrage par une balise <script> (même modèle que l'anonymisation) ;
 *  - les règles sont REPRISES TELLES QUELLES de FUSION (moteur de
 *    regroupement par unité foncière, index.html de fusion-frontend) ;
 *  - quand un dossier FUSION existe pour la société, ses groupes L'EMPORTENT
 *    toujours : l'outil appelant ne se sert de cette bibliothèque que pour les
 *    parcelles que FUSION ne couvre pas ;
 *  - le NUMÉRO DE VERSION change à CHAQUE modification d'une règle ; l'outil
 *    appelant l'inscrit à son journal avec le découpage obtenu.
 *
 * Règles métier (FUSION, arrêtées en septembre 2026) :
 *  - contiguïté calculée uniquement sur la géométrie cadastrale ;
 *  - un contact par un simple coin ne vaut PAS contiguïté : il faut une limite
 *    commune d'au moins `minCommun` mètres (1 m par défaut) ;
 *  - second test pour les contours décalés entre feuilles ou sections : deux
 *    limites qui se longent à moins de `tolerance` mètres (0,5 m par défaut)
 *    sur au moins `minCommun` mètres valent contiguïté ;
 *  - deux parcelles séparées par une voie forment deux unités foncières
 *    distinctes (le cadastre ne les fait pas se toucher) ;
 *  - numérotation : par ordre géographique (commune, puis sections), les plus
 *    grands groupes d'abord à égalité — comme la numérotation définitive de
 *    FUSION, hors bureau du service de la publicité foncière, que seul FUSION
 *    lit dans les états hypothécaires.
 *
 * Usage :
 *   const r = FidalGroupes.regrouper(parcelles, { premier: 1 });
 *     parcelles : [{ ref, commune?, nomCommune?, section?, geometrie }]
 *                 (geometrie : GeoJSON Polygon ou MultiPolygon, WGS84)
 *   → { version, groupes: [{ numero, refs: [...] }], sansGeometrie: [...] }
 *   Les parcelles sans contour ne sont jamais perdues : chacune forme un
 *   groupe à elle seule, en fin de numérotation, et figure dans sansGeometrie.

 *
 * 1.1 (08/12/2026) — AUCUNE RÈGLE CHANGÉE. Le calcul de contiguïté est exposé
 *   pour FUSION, qui garde sa propre numérotation et ses gestes (scission,
 *   rapprochements) mais ne calcule plus la contiguïté lui-même :
 *   FidalGroupes.adjacence(P, minCommun, tolerance)
 *     P : [{ i, anneaux: [[[x, y], …], …], bbox: { x1, y1, x2, y2 } }]
 *         (coordonnées déjà projetées en mètres, i = rang dans P)
 *   → tableau de Set : adjacence[i] = rangs des parcelles contiguës à i.
 */
(function (racine) {
  'use strict';

  var VERSION = '1.1 (08/12/2026, règles FUSION)';
  var DEFAUTS = { minCommun: 1, tolerance: 0.5, premier: 1 };
  var R_TERRE = 6378137;

  /* ---------- projection locale (mètres) ---------- */
  function projeter(lon, lat, lat0) {
    var rad = Math.PI / 180;
    return [R_TERRE * lon * rad * Math.cos(lat0 * rad), R_TERRE * lat * rad];
  }

  function anneauxDe(g, lat0) {
    var polys = !g ? null : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : null;
    if (!polys) return [];
    var out = [];
    polys.forEach(function (poly) {
      poly.forEach(function (anneau) {
        var pts = anneau.map(function (c) { return projeter(c[0], c[1], lat0); });
        if (pts.length > 2) out.push(pts);
      });
    });
    return out;
  }
  function surfaceAnneaux(anneaux) {
    var total = 0;
    anneaux.forEach(function (pts, k) {
      var s = 0;
      for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) s += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
      total += (k === 0 ? 1 : -1) * Math.abs(s / 2);
    });
    return Math.max(total, 0);
  }
  function bboxAnneaux(anneaux) {
    var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    anneaux.forEach(function (pts) {
      pts.forEach(function (p) {
        if (p[0] < x1) x1 = p[0]; if (p[1] < y1) y1 = p[1];
        if (p[0] > x2) x2 = p[0]; if (p[1] > y2) y2 = p[1];
      });
    });
    return { x1: x1, y1: y1, x2: x2, y2: y2 };
  }
  function distanceBoites(a, b) {
    var dx = Math.max(0, Math.max(a.x1 - b.x2, b.x1 - a.x2));
    var dy = Math.max(0, Math.max(a.y1 - b.y2, b.y1 - a.y2));
    return Math.hypot(dx, dy);
  }
  function distanceSegmentPoint(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    var t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  /* ---------- index de points (grille) ---------- */
  function creerGrille(pas) {
    var cases = new Map();
    var cle = function (a, b) { return a + '|' + b; };
    return {
      ajouter: function (x, y, id) {
        var k = cle(Math.floor(x / pas), Math.floor(y / pas));
        var l = cases.get(k); if (!l) { l = []; cases.set(k, l); }
        l.push({ x: x, y: y, id: id });
      },
      autour: function (x, y) {
        var cx = Math.floor(x / pas), cy = Math.floor(y / pas), out = [];
        for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) {
          var l = cases.get(cle(cx + a, cy + b)); if (l) out.push.apply(out, l);
        }
        return out;
      },
      dansBoite: function (x1, y1, x2, y2) {
        var out = [];
        for (var a = Math.floor(x1 / pas); a <= Math.floor(x2 / pas); a++)
          for (var b = Math.floor(y1 / pas); b <= Math.floor(y2 / pas); b++) {
            var l = cases.get(cle(a, b)); if (l) out.push.apply(out, l);
          }
        return out;
      }
    };
  }

  /* ---------- longueur de limite proche (contours décalés) ---------- */
  function longueurLimiteProche(A, B, tol, pas) {
    var total = 0;
    A.anneaux.forEach(function (ring) {
      for (var i = 0; i < ring.length - 1; i++) {
        var ax = ring[i][0], ay = ring[i][1], bx = ring[i + 1][0], by = ring[i + 1][1];
        var L = Math.hypot(bx - ax, by - ay); if (L === 0) continue;
        if (Math.min(ax, bx) - tol > B.bbox.x2 || Math.max(ax, bx) + tol < B.bbox.x1 ||
            Math.min(ay, by) - tol > B.bbox.y2 || Math.max(ay, by) + tol < B.bbox.y1) continue;
        var n = Math.max(1, Math.ceil(L / pas)), dedans = 0;
        for (var k = 0; k <= n; k++) {
          var t = k / n, px = ax + t * (bx - ax), py = ay + t * (by - ay), d = Infinity;
          for (var r = 0; r < B.anneaux.length; r++) {
            var r2 = B.anneaux[r];
            for (var j = 0; j < r2.length - 1 && d > tol; j++) {
              var v = distanceSegmentPoint(px, py, r2[j][0], r2[j][1], r2[j + 1][0], r2[j + 1][1]);
              if (v < d) d = v;
            }
          }
          if (d <= tol) dedans++;
        }
        total += L * dedans / (n + 1);
      }
    });
    return total;
  }

  /* ---------- adjacence (repris de FUSION, calculerAdjacence) ---------- */
  function adjacence(P, minCommun, tolContact) {
    var TOL = 0.20;                                // sommets quasi confondus (20 cm)
    var grille = creerGrille(Math.max(TOL, 0.5));
    var sommets = [];
    function idSommet(x, y) {
      var voisins = grille.autour(x, y);
      for (var i = 0; i < voisins.length; i++) if (Math.hypot(voisins[i].x - x, voisins[i].y - y) <= TOL) return voisins[i].id;
      var id = sommets.length; sommets.push({ x: x, y: y }); grille.ajouter(x, y, id); return id;
    }
    // 1. accrochage des sommets
    var anneauxIds = P.map(function (p) { return p.anneaux.map(function (pts) { return pts.map(function (pt) { return idSommet(pt[0], pt[1]); }); }); });
    // 2. densification des jonctions en T
    var anneauxDenses = anneauxIds.map(function (anneaux) {
      return anneaux.map(function (ids) {
        var sortie = [];
        for (var i = 0; i < ids.length - 1; i++) {
          var a = sommets[ids[i]], b = sommets[ids[i + 1]];
          sortie.push(ids[i]);
          var dx = b.x - a.x, dy = b.y - a.y, long2 = dx * dx + dy * dy;
          if (long2 < 1e-9) continue;
          var inserts = [];
          grille.dansBoite(Math.min(a.x, b.x) - TOL, Math.min(a.y, b.y) - TOL, Math.max(a.x, b.x) + TOL, Math.max(a.y, b.y) + TOL).forEach(function (s) {
            if (s.id === ids[i] || s.id === ids[i + 1]) return;
            var t = ((s.x - a.x) * dx + (s.y - a.y) * dy) / long2;
            if (t <= 0.0001 || t >= 0.9999) return;
            if (Math.hypot(s.x - (a.x + t * dx), s.y - (a.y + t * dy)) <= TOL) inserts.push({ t: t, id: s.id });
          });
          inserts.sort(function (u, v) { return u.t - v.t; });
          var dernier = -1;
          inserts.forEach(function (o) { if (o.id !== dernier) { sortie.push(o.id); dernier = o.id; } });
        }
        sortie.push(ids[ids.length - 1]);
        return sortie;
      });
    });
    // 3. limites communes
    var aretes = new Map();
    anneauxDenses.forEach(function (anneaux, ip) {
      anneaux.forEach(function (ids) {
        for (var i = 0; i < ids.length - 1; i++) {
          var a = ids[i], b = ids[i + 1]; if (a === b) continue;
          var k = Math.min(a, b) + '-' + Math.max(a, b), e = aretes.get(k);
          if (!e) { e = { longueur: Math.hypot(sommets[a].x - sommets[b].x, sommets[a].y - sommets[b].y), parcelles: new Set() }; aretes.set(k, e); }
          e.parcelles.add(ip);
        }
      });
    });
    var partage = new Map();
    aretes.forEach(function (e) {
      if (e.parcelles.size < 2) return;
      var l = Array.from(e.parcelles);
      for (var i = 0; i < l.length; i++) for (var j = i + 1; j < l.length; j++) {
        var k = Math.min(l[i], l[j]) + '-' + Math.max(l[i], l[j]);
        partage.set(k, (partage.get(k) || 0) + e.longueur);
      }
    });
    var adj = P.map(function () { return new Set(); });
    partage.forEach(function (longueur, k) {
      if (longueur < minCommun) return;            // coin unique ou contact négligeable
      var ab = k.split('-').map(Number); adj[ab[0]].add(ab[1]); adj[ab[1]].add(ab[0]);
    });
    // 4. contours décalés entre feuilles ou sections
    if (tolContact > 0) {
      var pas = Math.max(0.25, Math.min(1, minCommun / 2 || 0.5)), cell = 50, cases = new Map(), vus = new Set();
      P.forEach(function (p) {
        for (var cx = Math.floor(p.bbox.x1 / cell); cx <= Math.floor(p.bbox.x2 / cell); cx++)
          for (var cy = Math.floor(p.bbox.y1 / cell); cy <= Math.floor(p.bbox.y2 / cell); cy++) {
            var k = cx + '|' + cy; if (!cases.has(k)) cases.set(k, []); cases.get(k).push(p.i);
          }
      });
      P.forEach(function (p) {
        var cand = new Set();
        for (var cx = Math.floor((p.bbox.x1 - tolContact) / cell); cx <= Math.floor((p.bbox.x2 + tolContact) / cell); cx++)
          for (var cy = Math.floor((p.bbox.y1 - tolContact) / cell); cy <= Math.floor((p.bbox.y2 + tolContact) / cell); cy++)
            (cases.get(cx + '|' + cy) || []).forEach(function (j) { if (j !== p.i) cand.add(j); });
        cand.forEach(function (j) {
          if (adj[p.i].has(j)) return;
          var pk = Math.min(p.i, j) + '-' + Math.max(p.i, j); if (vus.has(pk)) return; vus.add(pk);
          var q = P[j];
          if (distanceBoites(p.bbox, q.bbox) > tolContact) return;
          // un simple coin cumule ~2×tol de « limite proche » : on l'écarte
          if (longueurLimiteProche(p, q, tolContact, pas) >= minCommun + 2 * tolContact) { adj[p.i].add(j); adj[j].add(p.i); }
        });
      });
    }
    return adj;
  }

  function composantes(n, adj) {
    var restant = new Set(); for (var i = 0; i < n; i++) restant.add(i);
    var blocs = [];
    while (restant.size) {
      var depart = restant.values().next().value, bloc = [depart], pile = [depart];
      restant.delete(depart);
      while (pile.length) {
        var c = pile.pop();
        adj[c].forEach(function (v) { if (restant.has(v)) { restant.delete(v); bloc.push(v); pile.push(v); } });
      }
      blocs.push(bloc);
    }
    return blocs;
  }

  // section lue dans la référence à 14 caractères (INSEE 5 + préfixe 3 + section 2 + numéro 4)
  function sectionDe(p) {
    if (p.section) return String(p.section);
    var r = String(p.ref || '').replace(/\s+/g, '');
    return r.length === 14 ? r.slice(8, 10).replace(/^0(?=[A-Z])/, '') : '';
  }

  /* ---------- point d'entrée ---------- */
  function regrouper(parcelles, options) {
    var o = Object.assign({}, DEFAUTS, options || {});
    var liste = (parcelles || []).filter(function (p) { return p && p.ref; });
    var avec = liste.filter(function (p) { return p.geometrie && (p.geometrie.type === 'Polygon' || p.geometrie.type === 'MultiPolygon'); });
    var sans = liste.filter(function (p) { return avec.indexOf(p) < 0; });

    var somme = 0, nb = 0;
    var parcourir = function (c) { if (typeof c[0] === 'number') { somme += c[1]; nb++; return; } c.forEach(parcourir); };
    avec.forEach(function (p) { parcourir(p.geometrie.coordinates); });
    var lat0 = nb ? somme / nb : 46;

    var P = [];
    avec.forEach(function (p) {
      var anneaux = anneauxDe(p.geometrie, lat0);
      if (!anneaux.length) { sans.push(p); return; }
      P.push({ i: P.length, src: p, anneaux: anneaux, surface: surfaceAnneaux(anneaux), bbox: bboxAnneaux(anneaux) });
    });

    var adj = adjacence(P, Number(o.minCommun) || 0, Number(o.tolerance) || 0);
    var blocs = composantes(P.length, adj).map(function (b) {
      var membres = b.map(function (i) { return P[i]; });
      var noms = membres.map(function (m) { return m.src.nomCommune || m.src.commune || ''; }).filter(Boolean).sort();
      var sections = Array.from(new Set(membres.map(function (m) { return sectionDe(m.src); }).filter(Boolean))).sort();
      return {
        refs: membres.map(function (m) { return m.src.ref; }).sort(),
        cle: [noms[0] || '~', sections.join(' ')].join('|'),
        taille: membres.length,
        surface: membres.reduce(function (s, m) { return s + m.surface; }, 0)
      };
    });
    blocs.sort(function (a, b) { return a.cle.localeCompare(b.cle, 'fr') || b.taille - a.taille || (a.refs[0] < b.refs[0] ? -1 : 1); });
    sans.sort(function (a, b) { return String(a.ref).localeCompare(String(b.ref)); });

    var numero = Number(o.premier) || 1, groupes = [];
    blocs.forEach(function (b) { groupes.push({ numero: numero++, refs: b.refs, surface: Math.round(b.surface) }); });
    sans.forEach(function (p) { groupes.push({ numero: numero++, refs: [p.ref], surface: null, sansGeometrie: true }); });

    return {
      version: VERSION,
      reglages: { minCommun: o.minCommun, tolerance: o.tolerance },
      groupes: groupes,
      sansGeometrie: sans.map(function (p) { return p.ref; })
    };
  }

  racine.FidalGroupes = {
    VERSION: VERSION,
    regrouper: regrouper,
    adjacence: function (P, minCommun, tolerance) {
      return adjacence(P, Number(minCommun) || 0, tolerance == null ? DEFAUTS.tolerance : Number(tolerance) || 0);
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
