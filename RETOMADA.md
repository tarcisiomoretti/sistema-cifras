# Retomada — Sistema de Cifras

> Documento rápido para retomar o trabalho depois de desligar a máquina.
> Estado em 20/12/2026.

## Onde está o projeto

- Pasta: `/home/tarcisio/Documentos/ProjetosPessoais/SistemaCifras`
- Repositório público: https://github.com/tarcisiomoretti/sistema-cifras
- App publicado: **https://tarcisiomoretti.github.io/sistema-cifras/**

## O que mudou nesta etapa

- **Banco e Geral são pastas separadas.** O Banco é o acervo (busca, importação); a Geral guarda os repertórios como subpastas reais. Um repertório contém **cópias** das cifras do Banco, com `rootKey: 'general'`, `originId` e `source: 'repertoire'`. O original nunca é movido nem apagado.
- **Busca só no Banco.** `.cifras-indice.json` fica na raiz do Banco e cobre só os originais; as cópias não são indexadas, então a busca não duplica a mesma cifra. O índice é atualizado em segundo plano quando o Banco é aberto.
- **Repertórios são pastas de verdade.** Criar/excluir atua na Geral. Excluir apaga só as cópias registradas; se houver arquivo desconhecido (inclusive oculto) na subpasta, a exclusão aborta. **Adicionar cifra** copia com sufixo ` (2)`, ` (3)`… nas colisões; **Remover cópia** apaga só a cópia (Desfazer quando seguro); **Atualizar cópia** traz o conteúdo atual do original.
- **Exportar pasta.** A pasta atual pode ser exportada em ZIP (arquivos originais) ou PDF único.
- **Dropbox desativado e removido.** O SDK, o `config.js` e todo o código de nuvem
  saíram do app. Não há mais login, sincronização, `_cifras-meta.json` nem cache
  relacionado ao Dropbox.
- **Pasta das cifras (mapeamento local).** O botão **Pasta das cifras** abre a tela da pasta.
  O app usa `showDirectoryPicker` (File System Access API) para o usuário escolher
  uma pasta do tablet. A pasta fica guardada no IndexedDB e é relida ao abrir o app.
- **A pasta vira a biblioteca.** O app varre a pasta e as subpastas e lista
  automaticamente **PDF, DOC, DOCX, PNG, JPG e WEBP**. As cifras existentes não são
  copiadas nem apagadas do tablet. Ao adicionar/remover arquivos, use **Atualizar lista**.
- **Índice na pasta do Banco.** O app grava `.cifras-indice.json` na raiz do Banco com
  metadados e texto extraído, atualizado em segundo plano. Backups `.json` antigos não
  são gravados nem restaurados automaticamente; a store `lists` do IndexedDB foi mantida
  só para não descartar dados da versão anterior, mas o app novo não a utiliza.
- **Importação grava na pasta.** Quando a pasta está conectada, um arquivo importado é
  salvo nela (além de aparecer na biblioteca). Sem pasta, fica no armazenamento interno.
- **Anotação em PDF.** O visualizador ganhou **Anotar**: desenhar com dedo/caneta
  (com pressão e eventos coalescidos do S Pen), escolher cor e espessura, desfazer,
  usar a borracha (botão do S Pen ou **⌫ Borracha**) e **Salvar no PDF**. A anotação
  é gravada no arquivo original, seja ele da pasta ou interno. Antes da primeira
  anotação o app guarda uma cópia limpa; **Remover anotações** restaura essa cópia.
- **Localizar arquivo.** Em **Mais opções → Localizar arquivo**, o app mostra o caminho relativo dentro da
  pasta e permite copiá-lo. O navegador não abre o Samsung Notes direto no arquivo;
  o fluxo confiável é Meus Arquivos → arquivo → **Abrir com** → Samsung Notes.
- **Fila do repertório.** Abrir uma cópia na Geral monta a fila com as cópias da pasta atual,
  em ordem natural de nome, com `queueSource: 'repertoire'`. A leitura e o pré-carregamento
  usam a raiz da cifra (`general` para cópias, `bank` para originais); blobs internos seguem
  na store `files`. A exportação da pasta atual usa originais no Banco e cópias na Geral.
- **Reconexão das duas pastas.** Handles de `bank` e `general` ficam no IndexedDB; chaves
  antigas `library`/`dir` servem apenas para migração. Ao reconectar, o app não varre a
  pasta inteira sozinho: as cifras são abertas pelo caminho salvo. Use **Atualizar lista**
  no Banco para reler os originais.
- **Excluir com opção.** Para cifra da pasta, **Ocultar da biblioteca** mantém o arquivo;
  **Apagar da pasta** remove o arquivo definitivamente, com confirmação.
- **Caminhos após reinstalar.** Se o registro guardou `Antiga/Cifra.pdf` e o arquivo agora
  está em outro caminho, a leitura seguinte relocaliza pelo nome/tamanho e mantém o
  mesmo ID, etiquetas e favoritos, sem marcar como ausente.
- **Abrir em outro app.** Em **Mais opções → Abrir em outro app**, o app compartilha o arquivo com o
  aparelho; se o Samsung Notes não aparecer no menu, **Localizar arquivo** mostra o caminho
  para abrir pelo Meus Arquivos. **Baixar cópia** salva uma cópia em Downloads.
- **Imagens abrem no visualizador**, com zoom, como os PDFs.
- **Busca pelo texto** dos PDFs/DOCX é preparada aos poucos ao abrir cada cifra;
  também existe o botão **Preparar busca pelo texto** na tela da pasta.
- Arquivos que somem da pasta ficam marcados como **ausentes**, sem perder
  etiquetas, favoritas e repertórios.
- Importação manual continua disponível (PDF, DOC, DOCX, PNG, JPG). Com pasta conectada
  ela grava o original na pasta; sem pasta, mantém a cópia no armazenamento interno.
- O `sw.js` foi para **`cifras-v24`**.
- **Troca de cifra no visualizador.** Os botões ◀ ▶, as setas do teclado e o deslize
  horizontal funcionam. Ao abrir uma cifra de um repertório, o app pré-carrega em
  segundo plano as demais cifras **daquele repertório**, começando pelas mais
  próximas e espaçando o trabalho para não atrasar a primeira página. Ao abrir pela
  biblioteca, nada é pré-carregado. O cache é liberado ao fechar o visualizador.
- **Zoom por pinsa sem perder os botões.** A pinsa na tela usa o zoom do próprio app
  dentro do visualizador; o navegador não amplia a página inteira, então a barra com
  fechar, anterior/próxima e os demais botões continua fixa no topo. O gesto de dois
  dedos ajusta o zoom mantendo o ponto tocado como referência; use a pinsa ou os botões
  **−** e **+** para ampliar a cifra.
- O **PDF único** do repertório agora usa **sempre o mesmo tamanho A4** em todas as
  páginas, inclusive imagens. A orientação (retrato ou paisagem) é definida pela
  primeira cifra; as demais são reduzidas/proporcionais para caber sem corte. Assim
  o leitor não fica alternando o tamanho de uma cifra para outra. PDFs e imagens
  entram nesta ordem; WebP é convertido para PNG; DOC/DOCX ficam de fora com aviso.
- As pastas pedem permissão de **leitura e escrita** porque o Banco recebe arquivos
  importados, o índice e anotações, e a Geral recebe criação/cópia/exclusão de
  repertórios. Fora essas ações explícitas, o app não altera nem apaga as cifras.

## Navegação, sessão e memória (v24)

- O botão voltar do Android usa o histórico: fecha anotação, menu, modal e visualizador;
  na raiz pede um segundo toque para sair.
- A sessão (busca, ordenação, zoom, **área ativa**, pasta/repertório e cifra com rolagem)
  é salva em `localStorage` e reaplicada antes da primeira renderização, por até 12 horas.
  Sessões antigas sem `activeArea` voltam ao Banco.
- O pré-carregamento ficou limitado às duas cifras vizinhas; ao ocultar o app, PDFs
  pré-carregados e blobs são liberados. A tela fica acesa no visualizador quando o
  navegador permite (Wake Lock).
- Backup `.json` pode ser baixado/importado fora da pasta; a tela da pasta mostra o
  espaço usado. Exclusões e remoções de música oferecem **Desfazer**.

## Como testar no tablet

1. Atualizar o app (fechar/abrir ou puxar para atualizar).
2. Tocar em **Pastas das cifras** → **Escolher pasta** em **Banco de cifras** e, depois, em **Pasta geral (repertórios)**.
3. Escolher a pasta do acervo no Banco e uma pasta separada para os repertórios na Geral.
4. Confirmar que PDFs, DOCs, DOCXs e PNGs aparecem na lista do Banco.
5. Abrir um PDF, um DOCX e uma imagem.
6. Fechar e abrir o app; se o navegador pedir, tocar em **Pastas das cifras → Liberar acesso/Reconectar**
   em cada área. Abrir uma cifra antes de reconectar e confirmar que o app pede o acesso em vez de
   dizer que o arquivo sumiu.
7. Colocar um arquivo novo no Banco e tocar em **Pastas das cifras → Atualizar lista**.
8. Conferir se `.cifras-indice.json` apareceu na raiz do Banco. Conferir que a Geral não ganhou
   índice nem arquivos de cifra fora das subpastas de repertório.
9. Importar um PDF pelo botão **Importar** e conferir se o arquivo apareceu na pasta.
10. Abrir um PDF, tocar em **Anotar**, fazer um traço e salvar; fechar e abrir de novo
    para confirmar que a anotação ficou no arquivo. Testar a borracha pelo botão
    **⌫ Borracha** e pelo botão do S Pen. Testar **Remover anotações**.
11. Em **Editar** uma cifra da pasta, testar **Ocultar da biblioteca** e **Apagar da pasta**.
12. Na Geral, criar um repertório, usar **Adicionar cifra** para copiar duas cifras do Banco,
    abrir a primeira e conferir que a fila tem as duas cópias em ordem de nome e que a leitura
    vem da cópia (edite a cópia no Meus Arquivos e reabra). Conferir que a busca global mostra
    só a cifra do Banco, não a cópia.
13. Remover uma cópia e conferir que o original continua no Banco; excluir o repertório e
    conferir que só as cópias registradas saíram. Colocar um arquivo desconhecido na subpasta
    e confirmar que a exclusão é abortada. Fechar e reabrir o app: a área e a pasta voltam.
14. Abrir **Mais opções → Localizar arquivo** e testar **Copiar caminho**; abrir o arquivo pelo Meus Arquivos
    com o Samsung Notes.
15. Em um repertório, abrir uma cifra e dar zoom com dois dedos (pinsa). Confirmar que
    a barra de botões continua visível e que a cifra aumenta/diminui sem a página
    inteira ser ampliada. Testar também os botões **−** e **+**.
16. Exportar um repertório com PDFs de tamanhos diferentes (A4, Carta e uma página
    girada) em **PDF único** e conferir se todas as páginas saem no mesmo tamanho A4,
    sem conteúdo cortado.

## Pendências conhecidas / decisões em aberto

- Testar em tablet real: o navegador pode não oferecer `showDirectoryPicker`.
  Se não oferecer, o app orienta a usar **Importar arquivos / pasta** (cópia).
- `.doc` antigo é listado, mas o navegador não consegue abrir. Converter para
  `.docx` ou PDF.
- O navegador pode exigir confirmar o acesso à pasta após reiniciar; o botão
  **Reconectar** resolve.
- Ainda não há transposição de tom.
- A borracha apaga os traços da sessão atual. Depois de salvar, a anotação vira
  parte do PDF; use **Remover anotações** para voltar à cópia original guardada
  antes da primeira anotação desta versão. PDFs anotados por versões anteriores
  não têm essa cópia.
- Repertórios grandes (zip/PDF único) ainda dependem da memória do tablet.

## Documentação detalhada

- `README.md` — o que funciona, limitações, estrutura e licenças.
- `Sistema de Cifras o que foi feito e plano do OneDrive.md` — plano geral e
  histórico das seções 11 (OneDrive) e 12 (Dropbox), mantido como registro.

## Fluxo de publicação (lembrete)

1. Alterar os arquivos.
2. **Subir `CACHE_VERSION` em `sw.js`** a cada publicação (agora em `cifras-v24`).
3. `git commit` + `git push origin main`.
4. O GitHub Pages publica sozinho em ~1 minuto.

## Ambiente de teste

- Não há Node/npm na máquina.
- Selenium no venv: `/tmp/opencode/venv` (selenium + esprima).
- Firefox headless: `/snap/firefox/current/usr/lib/firefox/firefox`.
- Servidor local: `python3 -m http.server 8765 --bind 127.0.0.1`.
- Teste do mapeamento de pasta e backup do banco: `/tmp/opencode/smoke_pasta.py`
  (mock de `showDirectoryPicker` com PNG/DOCX em subpasta, gravação e restauração
  de `cifras-backup.json`).
- Teste de repertório: `/tmp/opencode/smoke_repertorio.py` (expansão ao clicar e
  arraste pela alça ⠿ no modo de edição).
- Checagem de sintaxe: `esprima` (trocar `6_000_000` por `6000000` antes de validar).
- `gh` autenticado como `tarcisiomoretti`.
