// Spanish (Mexico): only the text that differs from Spanish (Spain).
import base from "./es-ES";

const catalog: Record<string, string> = {
  ...base,
  "Signed in somewhere you no longer use? Sign out everywhere except this browser.": "¿Tienes una sesión abierta en algún lugar que ya no usas? Cierra la sesión en todas partes excepto en este navegador.",
  "Added {name}. Give them their username and password; they can change the password after signing in.": "Se agregó a {name}. Dale su nombre de usuario y contraseña; podrá cambiar la contraseña después de iniciar sesión.",
  "Add a person": "Agregar una persona",
  "Add person": "Agregar persona",
  "Forgot your password? Ask an admin of this Audiotheca to set a new one.": "¿Olvidaste tu contraseña? Pide a un administrador de este Audiotheca que establezca una nueva.",
  "Add marker at the playhead": "Agregar un marcador en el cursor de reproducción",
  "Add audio track": "Agregar pista de audio",
  "Add bus": "Agregar bus",
  "Add MIDI track": "Agregar pista MIDI",
  "Import video to score": "Importar video para musicalizar",
  "Show me around": "Muéstrame la aplicación",
  "Mix and edit in a full workstation, play sets in DJ mode, or step into a 3D room. Studio projects are saved for you alone.": "Mezcla y edita en una estación de trabajo completa, toca sets en el modo DJ o entra en una sala 3D. Los proyectos de Studio se guardan solo para ti.",
  "Press Ctrl+K (Cmd+K on a Mac) to jump to any page or run any action by name.": "Presiona Ctrl+K (Cmd+K en una Mac) para ir a cualquier página o ejecutar cualquier acción por su nombre.",
  "Change your name and password here, sign out other devices, and open People and access to add people and set their roles.": "Cambia aquí tu nombre y contraseña, cierra la sesión en otros dispositivos y abre Personas y acceso para agregar personas y asignar sus roles.",
  "These are the folders Audiotheca may scan. Scans and live moves never reach outside them, so add each library folder here first.": "Estas son las carpetas que Audiotheca puede analizar. Los análisis y los movimientos reales nunca salen de ellas, así que agrega aquí primero cada carpeta de biblioteca.",
  "Play albums, playlists and podcasts, stream to phones and speakers": "Reproduce álbumes, listas y podcasts, y transmite a celulares y bocinas",
  "Add vendor keywords, harvest gaps, and export feedback": "Agrega palabras clave de fabricantes, recoge lo que falta y exporta comentarios",
};

export default catalog;
