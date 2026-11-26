# Contribuer à Package Tracker

Merci de ton intérêt pour le projet ! Voici comment ajouter un nouveau transporteur ou proposer une amélioration proprement.

## 🚀 Lancer en local

```bash
npm install
npm test
```

## ➕ Ajouter un nouveau transporteur

1. **Catalogue (`src/config.js`)** : ajoute les métadonnées du transporteur dans `CARRIERS` (nom, emoji, couleurs hex/int, URL de suivi publique, `liveKeyless`).
2. **Provider (`src/trackers/providers/<nom>.js`)** : crée une fonction `query<Nom>(trackingId, options)` qui retourne :
   - `null` si le numéro n'est pas trouvé chez ce transporteur
   - sinon un objet normalisé (`found`, `pending`, `carrier`, `carrierLabel`, `provider`, `trackingId`, `status`, `category`, `isFinal`, `stepId`, `stepTotal`, `estimatedDelivery`, `deliveryDate`, `pickupPoint`, `trackingUrl`, `events`, `meta`).
   - Utilise `buildEventHash`, `classifyStatus`, `fetchWithRetry` et `sortEventsNewestFirst` depuis `src/trackers/types.js`.
3. **Orchestrateur & détection (`src/trackers/index.js` et `src/trackers/detector.js`)** :
   - Enregistre le provider dans `PROVIDERS` et `getDefaultProviderForCarrier`.
   - Ajoute la règle de format dans `CARRIER_PATTERNS` si le transporteur possède un format identifiable.
4. **UI & choix manuel (`src/services/messageBuilder.js`, `src/commands/suivi.js`, `src/services/packageService.js`)** :
   - Ajoute le transporteur dans `SELECTABLE_CARRIERS`, `CARRIER_CHOICES` et `CARRIER_ALIASES`.
5. **Tests (`tests/test-trackers.js`)** :
   - Ajoute des tests unitaires avec des **données fictives / anonymisées** (ne jamais commiter de vrais numéros de suivi, adresses, codes postaux personnels ou tokens).

## ✅ Checklist avant Pull Request

- [ ] Aucun token, ID personnel, numéro de suivi réel ou adresse dans le code et les tests
- [ ] `npm test` passe sans erreur
- [ ] Vérification syntaxique OK (`node --check`)
