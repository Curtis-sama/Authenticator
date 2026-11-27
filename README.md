# Authenticator Autofill

Extension pour **Microsoft Edge** et **Google Chrome** qui **remplit automatiquement les codes 2FA** (les codes à 6 chiffres de Google Authenticator) dès qu'une page de connexion les demande : GitHub, Google, Microsoft, etc.

C'est le même principe que KeePass/KeePassXC pour les codes OTP : un coffre chiffré sur ton ordinateur, avec en plus le remplissage automatique.

## Comment ça marche

Google Authenticator ne peut pas être « connecté » à un ordinateur : il n'a pas d'API. Mais un code 2FA est calculé uniquement à partir d'une **clé secrète** et de **l'heure** (standard TOTP, RFC 6238).
On copie donc ces clés dans l'extension grâce à la fonction d'export de Google Authenticator. L'extension calcule alors **exactement les mêmes codes** que ton téléphone, en même temps.

Ton téléphone continue de fonctionner normalement et reste ta copie de secours.

```
Page de connexion GitHub ──► l'extension voit un champ « code »
                             └─ le site est-il github.com ? oui
                             └─ calcule le code avec la clé GitHub
                             └─ remplit le champ ✅
```

## Installation (5 minutes)

1. Télécharge ce dépôt (bouton **Code → Download ZIP** sur GitHub) et décompresse-le dans un dossier que tu ne supprimeras pas, par exemple `Documents\Authenticator`. Le navigateur charge l'extension depuis ce dossier.

### Microsoft Edge

2. Tape `edge://extensions` dans la barre d'adresse.
3. Active **Mode développeur** (interrupteur en bas du menu de gauche ; sur une fenêtre étroite, ouvre d'abord le menu ☰).
4. Clique sur **Charger l'extension décompressée** et choisis le dossier `extension`.
5. Épingle l'icône : bouton **Extensions** 🧩 à droite de la barre d'adresse → œil 👁 « Afficher dans la barre d'outils ».

Au démarrage, Edge peut afficher « Désactiver les extensions en mode développeur ». Clique sur la croix ou sur **Conserver** : c'est normal pour une extension installée à la main.

### Google Chrome

2. Ouvre `chrome://extensions`.
3. Active le **Mode développeur** (interrupteur en haut à droite).
4. Clique sur **Charger l'extension non empaquetée** et choisis le dossier `extension`.
5. Épingle l'extension : icône puzzle 🧩 → punaise 📌 à côté de « Authenticator Autofill ».

## Première utilisation

1. Clique sur l'icône de l'extension et **crée ton mot de passe maître**. Il chiffre tes clés et n'est enregistré nulle part. Si tu l'oublies, il faudra réimporter tes comptes.
2. Clique sur **Importer depuis Google Authenticator**. Une page s'ouvre.
3. Sur ton téléphone, dans Google Authenticator : **☰ → Transférer des comptes → Exporter des comptes**. Sélectionne tes comptes, puis appuie sur **Suivant**.
4. Montre le QR code à ta **webcam**. Tu peux aussi déposer une photo du QR code, ou coller le lien `otpauth-migration://…`.
5. Vérifie les sites associés à chaque compte, puis clique sur **Importer**.

Ensuite, connecte-toi normalement sur GitHub : le code se remplit tout seul.

### Ajouter un nouveau site plus tard

Quand un site te montre un QR code pour activer la 2FA :

- **Scanner le QR de cette page** dans l'extension lit le QR directement sur l'écran et associe automatiquement le site.
- Scanne-le **aussi avec Google Authenticator** sur ton téléphone pour garder une copie de secours.

Si le site affiche plutôt une clé texte (« Impossible de scanner ? »), utilise **Ajouter à la main**.

> **Edge :** si le gestionnaire de mots de passe d'Edge propose aussi de remplir le champ de code, ignore-le. L'extension remplit le code d'elle-même.

## Ce que fait l'extension

| Situation | Comportement |
|---|---|
| Champ de code sur un site associé, coffre ouvert | Remplit le code automatiquement |
| Même chose, coffre verrouillé | Petite notification « déverrouille l'extension », puis remplissage dès que tu l'as déverrouillée |
| Plusieurs comptes pour le même site | Te propose de choisir le compte |
| Code qui expire dans moins de 2 secondes | Attend le code suivant pour éviter un refus |
| Site **non associé** (ex : faux site d'hameçonnage `github.com.arnaque.io`) | **Ne fait rien** |
| Code à 6 cases séparées | Remplit chaque case |

Dans le popup, un clic sur un code le copie, et **Modifier** permet de changer les sites associés.

## Sécurité

- Les clés sont chiffrées en **AES-256-GCM**. La clé de chiffrement est dérivée du mot de passe maître (**PBKDF2-SHA256, 600 000 itérations**).
- Une fois le coffre déverrouillé, la clé reste **uniquement en mémoire** et disparaît à la fermeture du navigateur. Le coffre se reverrouille aussi tout seul après le délai choisi (1 h par défaut).
- Un code n'est donné qu'à une page dont le **domaine réel**, vérifié par le navigateur, correspond au compte. Une page web ne peut ni lire les clés ni demander le code d'un autre site.
- La liste des sites est elle aussi chiffrée. Seule une empreinte (hash) des domaines est gardée en clair, pour savoir quand afficher « déverrouille l'extension ».
- Aucune connexion internet : rien ne sort de ton ordinateur.

⚠️ **À savoir :** l'ordinateur devient capable de produire tes codes 2FA. Quelqu'un qui aurait ton ordinateur **et** ton mot de passe maître **et** tes mots de passe aurait accès à tes comptes. Choisis donc un mot de passe maître solide et différent de tes autres mots de passe, et ne stocke pas tes mots de passe en clair à côté.

## Développement

```bash
npm install
npm test           # tests unitaires (vecteurs officiels RFC 6238, import, chiffrement)
npm run test:e2e   # test complet dans Chromium avec l'extension chargée
npm run package    # crée authenticator-autofill.zip
```

Structure :

```
extension/
  manifest.json      configuration Chrome (Manifest V3)
  background.js      coffre, déverrouillage, calcul des codes, contrôle des domaines
  content.js         détection et remplissage du champ de code dans les pages
  popup.*            fenêtre de l'icône : codes, ajout, réglages
  import.*           page d'import Google Authenticator (webcam / image / lien)
  src/totp.js        calcul TOTP (RFC 6238)
  src/otpauth.js     lecture des QR codes otpauth:// et otpauth-migration://
  src/vault.js       chiffrement du coffre
  src/qr.js          lecture de QR codes dans une image
  vendor/jsQR.js     bibliothèque de lecture de QR codes (Apache 2.0)
```
