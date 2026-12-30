// French (Canada): only the text that differs from French (France).
import base from "./fr-FR";

const catalog: Record<string, string> = {
  ...base,
  "Server limit of {size} MiB per project. An upstream proxy may allow less.": "Limite du serveur : {size} Mo par projet. Un proxy en amont peut autoriser moins.",
  "Take the app tour": "Faire le tour de l’application",
  "Tour": "Tour guidé",
  "Close the tour": "Fermer le tour guidé",
  "Close the tour (Esc)": "Fermer le tour guidé (Échap)",
  "Skip the tour": "Passer le tour guidé",
  "Show me around": "Faites-moi faire le tour",
  "You can take the tour later from Help or with Ctrl+K.": "Vous pourrez faire le tour guidé plus tard depuis l’Aide ou avec Ctrl+K.",
  "The browser blocked a new window, so {title} stays here. Allow pop-ups for Audiotheca to open panels in their own window.": "Le navigateur a bloqué une nouvelle fenêtre, {title} reste donc ici. Autorisez les fenêtres contextuelles pour Audiotheca afin d’ouvrir les panneaux dans leur propre fenêtre.",
  "Play albums, playlists and podcasts, stream to phones and speakers": "Écoutez des albums, listes de lecture et balados, diffusez vers des cellulaires et des haut-parleurs",
  "Album lookup, tempo and key, rename from tags, CUE splitting, UCS editing, sample packs, MIDI and presets, listening and offsite copies": "Recherche d’albums, tempo et tonalité, renommage depuis les étiquettes, découpe CUE, édition UCS, ensembles d’échantillons, MIDI et préréglages, écoute et copies hors site",
  "Account / e-mail": "Compte / courriel",
  "Podcasts and radio": "Balados et radio",
  "← All podcasts": "← Tous les balados",
  "Podcast": "Balado",
  "Podcast feed address (https://…)": "Adresse du flux du balado (https://…)",
  "Podcast feed address": "Adresse du flux du balado",
  "No podcasts yet.": "Aucun balado pour l’instant.",
  "-16 LUFS (podcast)": "-16 LUFS (balado)",
};

export default catalog;
