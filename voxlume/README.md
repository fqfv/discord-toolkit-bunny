# VoxLume (Kettu)

Port parcial do plugin VoxLume da extensão Discord Toolkit.

Na extensão, o VoxLume captura o áudio da call no navegador (ou num
servidor local) pra gerar legendas e injeta voz neural no microfone.
No Kettu, plugin não tem acesso ao áudio da ligação nem ao microfone,
então essa parte não porta.

O que porta é a voz traduzida:

- `/falar bora jogar uma?` — traduz pra inglês e manda como mensagem
  falada (TTS) do Discord; quem tá na call ouve.
- `/falar texto idioma:es` — fala em outro idioma.
- Nas configurações dá pra trocar o idioma padrão da voz.

## Instalar

Configurações → Kettu → Plugins → +, cole:

`https://raw.githubusercontent.com/fqfv/discord-toolkit-bunny/main/voxlume/`
