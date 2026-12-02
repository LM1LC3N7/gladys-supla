// -----------------------------------------------------------------------------
// The texts users read (status, action results, refusals, feature names), in
// English and French. A text never quotes a token, the address of the server
// nor anything typed by the user that was refused.
// -----------------------------------------------------------------------------

import { FEATURES as F } from './constants.js';

/** The text of a message in a language. */
export const word = (text, language) =>
  typeof text === 'string' ? text : (text?.[language] ?? text?.en ?? '');

const both = (en, fr) => ({ en, fr });
const MAX_STATUS = 900;

const KIND_NAMES = {
  thermometer: both('Thermometer', 'Thermomètre'),
  humidity: both('Humidity sensor', "Capteur d'humidité"),
  humidityTemperature: both('Temperature and humidity', 'Température et humidité'),
  pressure: both('Pressure sensor', 'Capteur de pression'),
  opening: both('Opening sensor', "Capteur d'ouverture"),
  light: both('Light', 'Lumière'),
  dimmer: both('Dimmer', 'Variateur'),
  rgb: both('RGB light', 'Lumière RVB'),
  dimmerRgb: both('RGB light and dimmer', 'Lumière RVB et variateur'),
  relay: both('Relay', 'Relais'),
  shutter: both('Roller shutter', 'Volet roulant'),
  gate: both('Gate', 'Portail'),
  garage: both('Garage door', 'Porte de garage'),
  lock: both('Door lock', 'Serrure'),
};

export const kindName = (kind, language = 'fr') =>
  word(KIND_NAMES[kind] ?? both(kind, kind), language);

const NAMES = {
  [F.TEMPERATURE]: both('Temperature', 'Température'),
  [F.HUMIDITY]: both('Humidity', 'Humidité'),
  [F.PRESSURE]: both('Pressure', 'Pression'),
  [F.CLOSED]: both('Closed', 'Fermé'),
  [F.POWER]: both('Power', 'Marche'),
  [F.BRIGHTNESS]: both('Brightness', 'Luminosité'),
  [F.COLOR]: both('Color', 'Couleur'),
  [F.SHUTTER_STATE]: both('Open / close / stop', 'Ouvrir / fermer / arrêter'),
  [F.POSITION]: both('Position (% open)', 'Position (% ouvert)'),
  [F.GATE_OPEN]: both('Open the gate', 'Ouvrir le portail'),
  [F.GATE_CLOSE]: both('Close the gate', 'Fermer le portail'),
  [F.GARAGE_OPEN]: both('Open the garage door', 'Ouvrir la porte de garage'),
  [F.GARAGE_CLOSE]: both('Close the garage door', 'Fermer la porte de garage'),
  [F.UNLOCK]: both('Open the door (unlock)', 'Ouvrir la porte (déverrouiller)'),
};

/** The name of a feature. */
export function featureName(key, language = 'fr', kind = undefined) {
  if (key === F.POWER && kind === 'relay') return word(both('Relay', 'Relais'), language);
  if (key === F.CLOSED && (kind === 'gate' || kind === 'garage')) {
    return word(both('Closed (sensor)', 'Fermé (capteur)'), language);
  }
  const name = NAMES[key];
  return name ? word(name, language) : key;
}

const CONFIG_ERRORS = {
  'no-token': both(
    'Type a SUPLA personal access token (SUPLA Cloud, My account, Integrations, Personal access tokens).',
    "Saisissez un jeton d'accès personnel SUPLA (SUPLA Cloud, Mon compte, Intégrations, Jetons d'accès personnels).",
  ),
  bearer: both(
    'Type the token alone, without "Bearer".',
    'Saisissez le jeton seul, sans « Bearer ».',
  ),
  'bad-token': both(
    'This is not a SUPLA personal access token (two parts joined by a dot, as SUPLA Cloud shows it once).',
    "Ce n'est pas un jeton d'accès personnel SUPLA (deux parties séparées par un point, tel que SUPLA Cloud l'affiche une fois).",
  ),
  'bad-server': both(
    'The server named inside this token cannot be read: copy the whole token again from SUPLA Cloud.',
    'Le serveur indiqué dans ce jeton est illisible : copiez de nouveau le jeton entier depuis SUPLA Cloud.',
  ),
  'not-https': both(
    'This token names a server without HTTPS: the token is only sent over HTTPS.',
    "Ce jeton désigne un serveur sans HTTPS : le jeton n'est envoyé qu'en HTTPS.",
  ),
};

const FAILURES = {
  unauth: both('token not taken (HTTP 401)', 'jeton non pris (HTTP 401)'),
  forbidden: both(
    'not allowed for this token (HTTP 403, scope missing)',
    'non autorisé pour ce jeton (HTTP 403, droit manquant)',
  ),
  rate: both('too many requests, paused', 'trop de requêtes, pause'),
  notfound: both('not found', 'introuvable'),
  refused: both('refused by SUPLA Cloud', 'refusé par SUPLA Cloud'),
  server: both('error of SUPLA Cloud', 'erreur de SUPLA Cloud'),
  redirect: both(
    'redirected (not SUPLA Cloud API v3?)',
    "redirigé (pas l'API v3 de SUPLA Cloud ?)",
  ),
  network: both('SUPLA Cloud unreachable', 'SUPLA Cloud injoignable'),
  tls: both('certificate of the server not valid', 'certificat du serveur non valide'),
  timeout: both('no answer in time', 'pas de réponse à temps'),
  size: both('answer too large', 'réponse trop grande'),
  format: both('answer not understood', 'réponse non comprise'),
  aborted: both('stopped', 'arrêté'),
};

const failureWord = (err) => FAILURES[err?.kind] ?? both('error', 'erreur');

const COMMANDS = {
  TURN_ON: both('Turn on', 'Allumer'),
  TURN_OFF: both('Turn off', 'Éteindre'),
  SET_RGBW_PARAMETERS: both('Brightness or color', 'Luminosité ou couleur'),
  REVEAL: both('Open the shutter', 'Ouvrir le volet'),
  SHUT: both('Close the shutter', 'Fermer le volet'),
  SHUT_PARTIALLY: both('Shutter position', 'Position du volet'),
  STOP: both('Stop the shutter', 'Arrêter le volet'),
  OPEN: both('Open', 'Ouvrir'),
  CLOSE: both('Close', 'Fermer'),
};
const commandName = (action) => COMMANDS[action] ?? both(action, action);

export const T = {
  join(parts) {
    const out = {};
    for (const lang of ['en', 'fr']) {
      out[lang] = parts
        .map((p) => word(p, lang))
        .filter(Boolean)
        .join(' ')
        .slice(0, MAX_STATUS);
    }
    return out;
  },
  configUnread: (s) =>
    both(
      `Gladys did not give the configuration: tried again in ${s} s.`,
      `Gladys n'a pas donné la configuration : nouvel essai dans ${s} s.`,
    ),
  configError: (code) => CONFIG_ERRORS[code] ?? CONFIG_ERRORS['bad-token'],
  tokenRefused: both(
    'SUPLA Cloud refused the token (HTTP 401: revoked, expired or mistyped): nothing is tried again until you save a new token or click Test.',
    "SUPLA Cloud a refusé le jeton (HTTP 401 : révoqué, expiré ou mal saisi) : rien n'est réessayé avant que vous enregistriez un nouveau jeton ou cliquiez sur Tester.",
  ),
  forbidden: both(
    'SUPLA Cloud does not let this token read the channels (HTTP 403: the "Channels (read)" scope is missing); read again later.',
    'SUPLA Cloud ne laisse pas ce jeton lire les canaux (HTTP 403 : le droit « Canaux (lecture) » manque) ; relu plus tard.',
  ),
  paused: (min) =>
    both(
      `SUPLA Cloud asked to wait (429 or 5xx): reads and commands paused for about ${min} min (Turn off, Stop and Close still go).`,
      `SUPLA Cloud a demandé d'attendre (429 ou 5xx) : lectures et commandes en pause pour environ ${min} min (Éteindre, Arrêter et Fermer partent quand même).`,
    ),
  quotaWait: (min) =>
    both(
      `The API quota of this account is nearly used (the SUPLA apps may share it): reads wait about ${min} min.`,
      `Le quota d'API de ce compte est presque épuisé (les applis SUPLA le partagent peut-être) : lectures en attente pendant environ ${min} min.`,
    ),
  connecting: both('Connecting to SUPLA Cloud...', 'Connexion à SUPLA Cloud...'),
  connected: ({ channels, offline, interval }) =>
    both(
      `Connected: ${channels} channel(s), ${offline} offline; read every ${interval} s.`,
      `Connecté : ${channels} canal(aux), ${offline} hors ligne ; lecture toutes les ${interval} s.`,
    ),
  skipped: (n) =>
    both(
      `${n} channel(s) of a kind this version does not handle (thermostats, meters...) left out.`,
      `${n} canal(aux) d'un type que cette version ne gère pas (thermostats, compteurs...) laissé(s) de côté.`,
    ),
  overflow: both(
    'More channels than the integration reads (500): the others are left out.',
    "Plus de canaux que l'intégration n'en lit (500) : les autres sont laissés de côté.",
  ),
  failure: (err) => {
    const what = failureWord(err);
    return both(`SUPLA Cloud: ${what.en}.`, `SUPLA Cloud : ${what.fr}.`);
  },
  dataUnreadable: both(
    '/data is unreadable: read again every 10 s; meanwhile the guards after a Close and the Turn offs to send again are kept in memory only.',
    '/data est illisible : relu toutes les 10 s ; en attendant, les gardes après Fermer et les Éteindre à renvoyer ne sont gardés qu’en mémoire.',
  ),
  badge: {
    unconfirmed: both('Last command not confirmed yet', 'Dernière commande pas encore confirmée'),
    missing: both(
      'Not in the last read of SUPLA Cloud',
      'Absent de la dernière lecture de SUPLA Cloud',
    ),
    offline: both('Offline in SUPLA Cloud', 'Hors ligne dans SUPLA Cloud'),
  },
  result: {
    sent: (action) => {
      const n = commandName(action);
      return both(
        `${n.en}: taken by SUPLA Cloud; done once a read shows it.`,
        `${n.fr} : pris par SUPLA Cloud ; fait quand une lecture le montre.`,
      );
    },
    unconfirmed: (action) => {
      const n = commandName(action);
      return both(
        `${n.en}: sent, without confirmation (no clear answer): reads follow.`,
        `${n.fr} : envoyé, sans confirmation (pas de réponse claire) : des relectures suivent.`,
      );
    },
    refused: (action, err) => {
      const n = commandName(action);
      const what = err?.kind === 'forbidden' ? T.noExecuteScope : failureWord(err);
      return both(
        `${n.en}: refused by SUPLA Cloud (${what.en}, HTTP ${err?.status ?? '?'}): nothing done.`,
        `${n.fr} : refusé par SUPLA Cloud (${what.fr}, HTTP ${err?.status ?? '?'}) : rien fait.`,
      );
    },
    nothingSent: (action, err) => {
      const n = commandName(action);
      const what = failureWord(err);
      return both(
        `${n.en}: not done (${what.en}): nothing sent.`,
        `${n.fr} : non fait (${what.fr}) : rien envoyé.`,
      );
    },
    keptUnconfirmed: both(
      'Turn off: sent, without confirmation (no clear answer): kept, sent again by the next reads (3 times at most) until the channel reads off.',
      'Éteindre : envoyé, sans confirmation (pas de réponse claire) : gardé, renvoyé par les prochaines lectures (3 fois au plus) jusqu’à ce que le canal se lise éteint.',
    ),
    kept: both(
      'Turn off: not taken yet by SUPLA Cloud: kept, sent again by the next reads (3 times at most) until the channel reads off.',
      'Éteindre : pas encore pris par SUPLA Cloud : gardé, renvoyé par les prochaines lectures (3 fois au plus) jusqu’à ce que le canal se lise éteint.',
    ),
    onAgain: both(
      'Turn off: taken by SUPLA Cloud, but the channel reads on again (turned on by the SUPLA app or a switch?): accepted, not sent again.',
      'Éteindre : pris par SUPLA Cloud, mais le canal se relit allumé (rallumé par l’appli SUPLA ou un interrupteur ?) : accepté, pas renvoyé.',
    ),
    confirmed: (action) => {
      const n = commandName(action);
      return both(`${n.en}: done, the channel reads so.`, `${n.fr} : fait, le canal se lit ainsi.`);
    },
    cannotConfirm: (action) => {
      const n = commandName(action);
      return both(
        `${n.en}: taken by SUPLA Cloud; no opening sensor to confirm it.`,
        `${n.fr} : pris par SUPLA Cloud ; pas de capteur d'ouverture pour le confirmer.`,
      );
    },
    notApplied: (action) => {
      const n = commandName(action);
      return both(
        `${n.en}: not applied yet (the channel does not read so). Check in the SUPLA app.`,
        `${n.fr} : pas encore appliqué (le canal ne se lit pas ainsi). Vérifiez dans l'appli SUPLA.`,
      );
    },
  },
  noExecuteScope: both(
    'token without the "Channels (execute actions)" scope?',
    'jeton sans le droit « Canaux (exécuter des actions) » ?',
  ),
  denied: {
    unknown: both('Unknown device or feature.', 'Appareil ou fonction inconnu.'),
    readOnly: both('This feature is read only.', 'Cette fonction est en lecture seule.'),
    badValue: both('This value cannot be sent.', 'Cette valeur ne peut pas être envoyée.'),
    notConfigured: both(
      'The integration is not configured: nothing sent.',
      "L'intégration n'est pas configurée : rien envoyé.",
    ),
    relaysOff: both(
      'Turning a relay on is off in the configuration (Allow turning relays on): nothing sent.',
      "Allumer un relais est désactivé dans la configuration (Autoriser l'allumage des relais) : rien envoyé.",
    ),
    gatesOff: both(
      'Gates and garage doors are off in the configuration (Allow opening gates and garage doors): nothing sent.',
      "Portails et portes de garage sont désactivés dans la configuration (Autoriser l'ouverture des portails et portes de garage) : rien envoyé.",
    ),
    doorsOff: both(
      'Opening doors is off in the configuration (Allow opening door locks): nothing sent.',
      "L'ouverture des portes est désactivée dans la configuration (Autoriser l'ouverture des serrures) : rien envoyé.",
    ),
    tokenRefused: both(
      'SUPLA Cloud refused the token: nothing sent.',
      'SUPLA Cloud a refusé le jeton : rien envoyé.',
    ),
    paused: (s) =>
      both(
        `SUPLA Cloud asked to wait (429 or 5xx): nothing sent, try again in ${s} s.`,
        `SUPLA Cloud a demandé d'attendre (429 ou 5xx) : rien envoyé, réessayez dans ${s} s.`,
      ),
    quota: both(
      'The API quota of this account is used up: nothing sent, try again later.',
      "Le quota d'API de ce compte est épuisé : rien envoyé, réessayez plus tard.",
    ),
    stopArrived: both(
      'A stop of this channel (Turn off, Stop, Close) came after this command: nothing sent.',
      'Un arrêt de ce canal (Éteindre, Arrêter, Fermer) est arrivé après cette commande : rien envoyé.',
    ),
    closeGuard: (s) =>
      both(
        `This gate was closed less than 30 s ago: nothing sent, try again in ${s} s.`,
        `Ce portail a été fermé il y a moins de 30 s : rien envoyé, réessayez dans ${s} s.`,
      ),
    busy: both(
      'Another command of this channel is running: nothing sent.',
      'Une autre commande de ce canal est en cours : rien envoyé.',
    ),
    gone: both(
      'SUPLA Cloud does not know this channel any more (404): nothing sent.',
      'SUPLA Cloud ne connaît plus ce canal (404) : rien envoyé.',
    ),
    readFailed: (err) => {
      const what = failureWord(err);
      return both(
        `The channel could not be read (${what.en}): nothing sent.`,
        `Le canal n'a pas pu être lu (${what.fr}) : rien envoyé.`,
      );
    },
    functionChanged: both(
      'The function of this channel changed in SUPLA Cloud: nothing sent; scan again and recreate the device.',
      'La fonction de ce canal a changé dans SUPLA Cloud : rien envoyé ; relancez la découverte et recréez l’appareil.',
    ),
    offline: both(
      'The channel is offline in SUPLA Cloud: nothing sent.',
      'Le canal est hors ligne dans SUPLA Cloud : rien envoyé.',
    ),
    configChanged: both(
      'The configuration changed during the command (another token): nothing sent.',
      'La configuration a changé pendant la commande (autre jeton) : rien envoyé.',
    ),
    tooLate: both(
      'SUPLA Cloud answered too slowly: nothing sent (Gladys waits 5 s at most).',
      'SUPLA Cloud a répondu trop lentement : rien envoyé (Gladys attend 5 s au plus).',
    ),
    unconfirmed: both(
      'Sent, without confirmation (no clear answer from SUPLA Cloud): reads follow.',
      'Envoyée, sans confirmation (pas de réponse claire de SUPLA Cloud) : des relectures suivent.',
    ),
    keptUnconfirmed: both(
      'Turn off sent, without confirmation: kept and sent again by the next reads until it reads off.',
      'Éteindre envoyé, sans confirmation : gardé et renvoyé par les prochaines lectures jusqu’à le lire éteint.',
    ),
    kept: both(
      'Turn off not taken yet: kept and sent again by the next reads.',
      'Éteindre pas encore pris : gardé et renvoyé par les prochaines lectures.',
    ),
    refusedBySupla: (err) => {
      const what = err?.kind === 'forbidden' ? T.noExecuteScope : failureWord(err);
      return both(
        `Refused by SUPLA Cloud (${what.en}): nothing done.`,
        `Refusée par SUPLA Cloud (${what.fr}) : rien fait.`,
      );
    },
    nothingSent: (err) => {
      const what = failureWord(err);
      return both(`Not done (${what.en}): nothing sent.`, `Non fait (${what.fr}) : rien envoyé.`);
    },
  },
  test: {
    paused: (message, s) =>
      both(
        `Not read now (pause, ${s} s left). ${word(message, 'en')}`,
        `Pas de lecture maintenant (pause, encore ${s} s). ${word(message, 'fr')}`,
      ),
    waiting: (message, s) =>
      both(
        `Read less than the refresh interval ago: next read in ${s} s. ${word(message, 'en')}`,
        `Lu il y a moins que l'intervalle de rafraîchissement : prochaine lecture dans ${s} s. ${word(message, 'fr')}`,
      ),
    ok: (n) =>
      both(
        `SUPLA Cloud reached, token accepted: ${n} channel(s).`,
        `SUPLA Cloud joint, jeton accepté : ${n} canal(aux).`,
      ),
  },
};
