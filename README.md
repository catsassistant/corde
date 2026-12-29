# Corde

App web per studiare la chitarra classica: spartito e tablatura, ascolto a ogni velocità, registrazione col microfono e controllo dell'esecuzione nota per nota (giusta, debole, sbagliata, mancante, fuori tempo), piano di studio, esercizi, accordatore e diario.

- `core.js`: lettura MusicXML/MXL/MIDI, sintesi, analisi dell'audio (gira anche in Node)
- `app.js`: interfaccia; i dati restano nel browser (IndexedDB)
- Spartito disegnato con [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org/)

Contiene solo esercizi e brani di pubblico dominio. Gli spartiti caricati restano sul dispositivo. Se accendi l'interruttore, le prove dal vivo (audio e dati) si salvano nel tuo repository GitHub privato, mai in uno pubblico.
