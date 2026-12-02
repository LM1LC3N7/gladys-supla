# SUPLA

Gladys lit votre installation SUPLA par **SUPLA Cloud** (cloud.supla.org, ou
votre propre SUPLA Cloud auto-hébergé) et son API v3, avec un jeton d'accès
personnel. Chaque canal d'un type géré devient un appareil à ajouter depuis la
Découverte.

Intégration non officielle, sans lien avec SUPLA. Jamais testé avec un vrai
appareil : écrite d'après la description de l'API de SUPLA Cloud et testée
contre un serveur simulé.

## Mise en place

1. Dans SUPLA Cloud : **Mon compte**, **Intégrations**, **Jetons d'accès
   personnels**, **Générer**. Droits : **Canaux (lecture)**, plus **Canaux
   (exécuter des actions)** pour les commandes.
2. Copiez le jeton entier : sa seconde partie (après le point) est l'adresse de
   votre SUPLA Cloud. Gladys n'envoie le jeton qu'à ce serveur, en HTTPS, avec
   un certificat valide (un SUPLA Cloud auto-hébergé avec un certificat
   auto-signé n'est pas encore pris en charge).
3. Collez-le dans la configuration de l'intégration, enregistrez, puis ajoutez
   les appareils depuis la Découverte.

## Ce qui est lu

| Fonction SUPLA                                                                                     | Fonctions Gladys                                  |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Thermomètre, humidité, température et humidité, pression                                           | température (°C), humidité (%), pression (hPa)    |
| Capteurs d'ouverture (portail, portillon, porte de garage, porte, volet, fenêtre, fenêtre de toit) | fermé (1 fermé, 0 ouvert)                         |
| Interrupteur d'éclairage, variateur, éclairage RVB, variateur et RVB                               | marche, luminosité, couleur                       |
| Interrupteur de puissance, minuterie d'escalier                                                    | relais (marche/arrêt)                             |
| Volet roulant                                                                                      | ouvrir / fermer / arrêter, position (% ouvert)    |
| Portail, porte de garage                                                                           | fermé (capteur associé), boutons Ouvrir et Fermer |
| Serrure de portillon, serrure de porte                                                             | bouton Ouvrir                                     |

Thermostats, compteurs, vannes et autres fonctions sont laissés de côté (le
statut les compte). Un canal hors ligne dans SUPLA Cloud ne publie rien et
affiche un badge « hors ligne » ; un « pas de valeur » d'un capteur (comme
-275 °C) n'est jamais publié.

Les canaux sont lus toutes les 60 s par défaut (30 à 3600), une requête par
lecture. SUPLA Cloud limite les requêtes d'API d'un compte : quand il en reste
peu, les lectures attendent la remise à zéro ; un 429 ou un 5xx met les
lectures en pause (1 min à 6 h, croissante, gardée après un redémarrage).

## Commandes et options

- **Jamais bloquées** : éteindre une lumière ou un relais, arrêter un volet,
  fermer un portail. Elles ne sont refusées que si l'intégration n'a pas de
  jeton valide, ou si SUPLA Cloud répond une erreur (action impossible sur ce
  canal, ou jeton sans le droit « exécuter des actions »). Aucune option,
  pause, quota, jeton refusé, canal hors ligne, lecture ou autre commande en
  cours ne les retient. Un Éteindre est gardé jusqu'à ce qu'une lecture montre
  le canal éteint : tant qu'il se lit allumé, les lectures suivantes le
  renvoient (3 fois au plus, 10 min au plus) ; une commande plus récente de ce
  canal, partie, l'annule. Un Fermer n'est jamais renvoyé de lui-même : une
  impulsion de plus pourrait rouvrir le portail.
- **Derrière une option, désactivée par défaut** : allumer un relais
  (_Autoriser l'allumage des relais_), ouvrir un portail ou une porte de
  garage (_Autoriser l'ouverture des portails et portes de garage_), ouvrir
  une serrure (_Autoriser l'ouverture des serrures_). Fermer une porte de
  garage exige aussi l'option des portails : une porte à bascule bouge à
  chaque impulsion, quelle que soit sa position. Pendant 30 s après un Fermer,
  l'Ouvrir de ce portail ou de cette porte de garage est refusé.
- **Libres** : allumer une lumière, luminosité, couleur, ouvrir, fermer et
  positionner un volet roulant.

Chaque commande (sauf celles jamais bloquées) lit d'abord le canal (fonction,
connexion, état), est revérifiée juste avant l'envoi et répond à Gladys en
3,5 s. Elle est « faite » quand une lecture suivante le montre (relectures à
3, 10 et 30 s) ; le résultat reste 10 min dans le statut de l'intégration.

## Vie privée

Le jeton est gardé par Gladys dans sa base, jamais réaffiché, jamais écrit
dans les journaux, le statut ni /data. Un jeton refusé ne laisse dans /data
qu'une marque salée de 16 bits, pour ne pas le réessayer tout seul après un
redémarrage.
