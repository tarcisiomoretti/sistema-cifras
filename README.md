# Sistema de Cifras

Biblioteca de cifras offline para igreja. Roda no navegador (tablet Android e iPhone), lê as cifras direto de uma pasta escolhida no aparelho e não precisa de servidor.

O modelo atual usa a **pasta do cartão SD como repertório**: cada pasta vira um repertório, com busca por nome/metadados/texto e visualização rápida.

## O que já funciona

- **Pasta das cifras**: escolha uma pasta do tablet (ou do computador) e o app lista automaticamente os PDF, DOC, DOCX e imagens (PNG/JPG) que estiverem nela, inclusive em subpastas. As cifras são lidas **direto da pasta**. Ao importar um arquivo novo com a pasta conectada, ele é gravado nessa pasta (e aparece nela); nada é movido ou apagado sem ação sua. Ao colocar ou remover arquivos, use **Atualizar lista**.
- **Reconexão e caminhos**: depois de reiniciar ou reinstalar, se o navegador deixar a pasta pendente de permissão, abrir uma cifra pede o acesso em vez de dizer que o arquivo sumiu. Arquivos que mudaram de pasta/nome são relocalizados pelo nome e tamanho, mantendo ID, repertórios, etiquetas e favoritos.
- **Banco na pasta**: o app grava automaticamente `cifras-backup.json` na pasta escolhida (metadados, repertórios, textos, ocultos e arquivos importados). Serve para sincronizar a pasta com o OneDrive e restaurar em outro aparelho. Numa instalação nova, ao escolher uma pasta que já tenha esse arquivo, o app restaura o banco automaticamente antes de gravar.
- Importar PDF, DOCX, DOC, PNG e JPG avulsos (arrastando ou pelo botão). Com uma pasta conectada, o arquivo original é salvo nela; sem pasta, fica no armazenamento interno do app.
- **Anotar no PDF**: abra a cifra e toque em **Anotar** para escrever com o dedo ou a caneta, com pressão e traço mais suave, escolher cor/espessura, desfazer, usar a **borracha** (botão do S Pen ou botão **Borracha**) e **Salvar no PDF**. As anotações são gravadas no próprio arquivo original (na pasta ou no armazenamento interno), inclusive em PDFs com páginas giradas. Antes da primeira anotação, o app guarda uma cópia limpa do PDF; **Mais opções → Remover anotações** restaura essa cópia.
- **Localizar arquivo**: em **Mais opções → Localizar arquivo**, o app mostra o caminho do arquivo dentro da pasta e permite copiá-lo, para abrir no Meus Arquivos → **Abrir com** → Samsung Notes. O navegador não consegue iniciar o Samsung Notes diretamente no arquivo da pasta.
- **Excluir sem perder o original**: para cifras da pasta, o app separa **Ocultar da biblioteca** (mantém o arquivo) de **Apagar da pasta** (remove definitivamente, com confirmação).
- Busca instantânea por nome, artista, tom, etiqueta e texto da letra (todas as páginas dos PDFs; a busca pelo texto é preparada aos poucos, ao abrir cada cifra, ou pelo botão **Preparar busca pelo texto**).
- Etiquetas, favoritas e edição de nome/artista/tom.
- Repertórios recolhíveis: toque no nome para expandir e ver todas as músicas.
- Repertórios com adicionar, reordenar pela alça de arraste, remover e tocar em sequência. Ao remover uma música ou excluir uma cifra/repertório, o aviso permite **Desfazer**.
- Exportar um repertório em `.zip` (arquivos originais) ou em um **PDF único** com as cifras em PDF e imagens, para baixar ou compartilhar. O PDF único padroniza todas as páginas no mesmo tamanho A4 (retrato ou paisagem, conforme a primeira cifra).
- Modo palco com PDF renderizado sob demanda, imagens, zoom, fundo invertido, troca de música pelos botões ◀ ▶, setas do teclado e deslize horizontal. Só as cifras vizinhas do repertório são pré-carregadas; as distantes são liberadas para economizar memória. A pinsa de dois dedos usa o zoom do próprio app e mantém a barra de botões fixa no topo. **Mais opções → Ir para página** salta para uma página do PDF e **Tela cheia** esconde as barras do navegador quando disponível. A tela fica acesa enquanto o visualizador está aberto, se o navegador permitir.
- Download do arquivo original e compartilhamento pelo menu do aparelho, em **Mais opções**. Ordenação da biblioteca por nome, mais recentes, artista ou tipo de arquivo.
- No visualizador, **Mais opções → Abrir em outro app** tenta compartilhar o arquivo; se o Samsung Notes não aparecer no menu, use **Localizar arquivo** para abrir pela pasta no Meus Arquivos. **Baixar cópia** guarda uma cópia em Downloads.
- **Botão voltar do Android**: fecha primeiro a anotação, o menu, o modal ou o visualizador; em Repertórios volta para a Biblioteca e, na tela inicial, pede um segundo toque para sair do app.
- **Sessão preservada**: ao minimizar ou depois de o Android encerrar o app, voltam a aba, a busca, a ordenação, o zoom, o repertório aberto e a cifra com a posição de leitura (por até 12 h).
- **Backup portátil**: além do `cifras-backup.json` na pasta, dá para **baixar** e **importar** o backup como `.json` em qualquer aparelho e ver o espaço usado pelo app.
- Tema claro/escuro salvo.
- Funciona **offline** depois da primeira visita, inclusive abrindo PDFs e imagens.
- Instalável como PWA quando servido por HTTPS.

## Como rodar

Na pasta do projeto:

```bash
python3 -m http.server 8000
```

Abra `http://localhost:8000`.

Para testar no tablet/iPhone na mesma rede, use o IP do computador, por exemplo `http://192.168.0.10:8000`. Instalar como app e usar o service worker exige **HTTPS** (ou `localhost`).

## Publicar no GitHub Pages

1. Crie um repositório e envie estes arquivos.
2. Em **Settings → Pages**, escolha a branch principal e a pasta raiz.
3. Abra o endereço `https://SEU-USUARIO.github.io/SEU-REPO/`.
4. No tablet, Chrome → **Instalar app**. No iPhone, Safari → **Adicionar à Tela de Início**.

Sempre que alterar o app, aumente `CACHE_VERSION` no começo de `sw.js` (por exemplo `cifras-v2`) para os aparelhos baixarem a versão nova.

## Estrutura

```text
index.html               tela principal
styles.css               estilos e temas
app.js                   lógica do app
theme-init.js            tema aplicado antes da primeira pintura
sw.js                    service worker (cache offline)
manifest.webmanifest     manifesto do PWA
icons/                   ícones do app
vendor/                  pdf.js 3.11.174, mammoth 1.6.0, JSZip 3.10.1 e pdf-lib 1.17.1, com licenças
```

Não há build nem dependências de CDN. As bibliotecas de PDF, DOCX, zip e junção de PDFs são servidas da própria pasta.

### Pasta das cifras

O botão **Pasta das cifras** abre a tela da pasta. O app usa a **File System Access API** do navegador
(`showDirectoryPicker`) para pedir acesso a uma pasta do aparelho. A escolha fica guardada
no IndexedDB; ao abrir o app de novo, o navegador pode pedir para confirmar o acesso —
basta tocar em **Reconectar**.

O app lê as cifras da pasta e só escreve nela quando você pede: ao importar um arquivo
(quando a pasta está conectada), ao salvar anotações feitas em um PDF e ao atualizar o
arquivo `cifras-backup.json`, usado como banco portátil. O backup é atualizado
automaticamente quando algo muda e também pode ser salvo ou restaurado pelos botões da tela
da pasta. Se o navegador não oferecer essa API (por exemplo, Firefox antigo), use
**Importar arquivos / pasta**; nesse caso os arquivos são copiados para o armazenamento
interno do app.

## Dados

Tudo fica no IndexedDB do navegador, na base `cifras` (versão 4):

- `songs` — metadados (nome, artista, tom, etiquetas, favorita, origem, caminho na pasta, hash, datas).
- `files` — arquivos importados como cópia em `Blob` (as cifras mapeadas da pasta **não** são copiadas).
- `originals` — cópia limpa de PDFs internos antes da primeira anotação, para **Remover anotações**.
- `texts` — texto extraído para a busca.
- `lists` — repertórios e ordem das músicas.
- `handles` — a referência à pasta escolhida (File System Access API).

Além do IndexedDB, a pasta escolhida guarda `cifras-backup.json` com os mesmos dados
(metadados, repertórios, textos, ocultos, arquivos importados e cópias originais de PDFs internos).
Ele é regravado automaticamente depois de alterações e pode ser restaurado em outro aparelho pela tela
da pasta. As cifras mapeadas não entram nesse arquivo: elas já estão na própria pasta. Para PDFs da pasta,
a cópia limpa para remover anotações fica em uma subpasta oculta `.cifras-originais`.

A versão 1 do banco (protótipo antigo, com blob e texto dentro de `songs`) é migrada automaticamente na primeira abertura.

Os campos `source`, `folderPath`, `missing` e `hash` identificam a origem e o estado de cada cifra. Cifras mapeadas usam `source: 'folder'` e `folderPath` (caminho relativo dentro da pasta).

## Limitações conhecidas

- A pasta só pode ser mapeada em navegadores com a **File System Access API** (Chrome/Edge no Android, tablet e computador). Sem essa API, use **Importar arquivos / pasta** (cópia).
- O navegador pode pedir para liberar o acesso à pasta de novo depois de fechar; toque em **Pasta das cifras → Reconectar**. Depois de reconectar, as cifras são abertas pelo caminho salvo; a lista inteira só é relida em **Atualizar lista**.
- Cada arquivo importado tem limite de 100 MB. O zip e o PDF único do repertório são montados na memória do aparelho; repertórios muito grandes podem demorar ou falhar em tablets com pouca memória.
- O PDF único inclui as cifras em PDF e imagens PNG/JPEG (WebP é convertido). Todas as páginas saem no mesmo tamanho A4; páginas com proporção diferente são reduzidas e centralizadas, sem corte. DOC/DOCX ficam de fora e o app avisa quais são; use o zip para levá-las.
- Ao abrir o app por `http://IP:8000`, o service worker e a instalação como PWA não funcionam. Além disso, o IndexedDB é separado por endereço e porta: se o IP do computador mudar, o tablet enxerga outro site e a biblioteca parece vazia. Para uso real, use um endereço HTTPS fixo.
- `.doc` antigo é listado e pode ser baixado, mas não abre no navegador. Converta para `.docx` ou PDF.
- No visualizador, use a pinsa de dois dedos ou os botões **−** e **+** para aumentar a cifra sem perder a barra de botões.
- PDFs escritos à mão (Samsung Notes) e imagens não têm texto; a busca encontra só pelo nome.
- A anotação grava no **próprio PDF original**, como pedido. Se quiser guardar uma versão sem anotações, mantenha uma cópia do arquivo antes de salvar. Depois de salva, a anotação vira parte do PDF e não pode ser apagada separadamente pela borracha em outra sessão. O botão **Remover anotações** restaura a cópia limpa guardada antes da primeira anotação feita por esta versão; PDFs anotados por versões anteriores não têm essa cópia.
- O navegador não consegue iniciar o Samsung Notes apontando direto para um arquivo da pasta. Use **Localizar arquivo** para copiar o caminho e abrir pelo Meus Arquivos, **Abrir em outro app** (compartilhamento) ou **Baixar cópia**; o Samsung Notes importa o PDF a partir daí.
- Não há transposição de tom.
- O Safari pode limpar dados de sites pouco usados. Instalar na Tela de Início e manter o app em uso reduz o risco; mantenha as cifras originais na pasta mapeada.
- O visualizador abre PDFs página a página, mantém só as páginas próximas na memória e libera as distantes; arquivos muito grandes ainda dependem da memória do aparelho.

## Testes feitos

- Mapeamento de pasta com PDF, DOCX e PNG, incluindo subpastas: os arquivos aparecem sozinhos na biblioteca, sem cópia, e a imagem abre no visualizador.
- Backup do banco em `cifras-backup.json` na pasta, automático e manual, com restauração conferida.
- Releitura da pasta: arquivos novos entram e os removidos ficam marcados como ausentes, sem apagar metadados.
- Importação com pasta conectada: o arquivo de teste foi gravado na pasta e o metadado ficou como `storage: 'folder'`; sem pasta, cai no armazenamento interno.
- Instalação nova com `cifras-backup.json` na pasta: o app restaurou o banco automaticamente antes de gravar e preservou a cifra e o repertório do backup.
- Caminho antigo no backup (`Antiga/Cifra.pdf`) com o arquivo agora na raiz: o app relocalizou pelo nome/tamanho, manteve o mesmo ID e o repertório, sem marcar como ausente.
- Exclusão de cifra da pasta: **Apagar da pasta** removeu o arquivo do mock e a linha da biblioteca; **Ocultar** mantém o arquivo.
- Anotação em PDF: traço desenhado no visualizador e salvo no arquivo original; o PDF foi regravado e reabriu com a anotação.
- Remover anotações: o app guardou o original interno, salvou o PDF anotado, restaurou o original e o PDF voltou ao tamanho inicial.
- Cópia limpa de PDF da pasta: foi gravada em `.cifras-originais/...`, restaurou o PDF sem anotações e acompanhou o arquivo quando ele mudou para uma subpasta; o caminho e o original foram atualizados.
- Localizar arquivo: o modal mostrou o caminho relativo da pasta e as instruções; para arquivo interno, orientou a baixar.
- Borracha: o botão do S Pen (eventos `button=5`/`buttons=32` e botão lateral como `button=2`) e o botão **⌫ Borracha** apagaram o traço; desfazer restaurou e o PDF salvou normalmente.
- Repertório recolhível: clique no cabeçalho expande e mostra todas as músicas; na edição, arraste pela alça ⠿ para reordenar sem bloquear a rolagem.
- Importação de PDF de 3 páginas, PDF de 40 páginas e DOCX.
- Busca sem acentos (`adoracao` encontra `adoração`).
- Edição de metadados e reimportação com o mesmo nome, preservando nome, artista, tom e etiquetas.
- Criação de repertório, adicionar, reordenar, tocar e excluir cifra com remoção do repertório.
- Visualizador de PDF com renderização sob demanda (1 canvas visível de 40 páginas) e zoom.
- Pinsa no visualizador: o zoom do app aumenta/diminui a cifra e a barra de botões permanece fixa, sem o zoom da página inteira.
- Visualizador de DOCX e de imagens.
- Exportação de repertório em zip, com dois arquivos na ordem correta (`01 - ...`, `02 - ...`), incluindo o caminho de "Compartilhar" com a tela de arquivo pronto.
- PDF único do repertório: 4 páginas na ordem correta (3 de um PDF de 3 páginas + 1 de outro), com o texto preservado, uma imagem incluída e a cifra DOCX avisada e excluída.
- PDF único com páginas de tamanhos diferentes (A4, Carta, quase quadrada e uma girada): todas saíram em A4 595,28 × 841,89, com o texto preservado e a página girada dentro dos limites.
- Tema persistente após recarregar.
- Migração do banco versão 1 para a versão atual.
- Uso offline com o servidor desligado, abrindo o app e um PDF.
- Botão voltar simulado no Firefox: fecha anotação, menu, modal e visualizador; volta de Repertórios para a Biblioteca; na raiz pede um segundo toque. A sessão foi restaurada após recarregar com a cifra e a posição de leitura.
- Backup `.json` baixado e reimportado em teste automatizado; desfazer exclusão de cifra, repertório e remoção de música; ordenação persistida; Tab preso no modal; anotação salva em PDF com página girada.

Ainda falta o teste real no tablet e no iPhone, principalmente a escolha da pasta no navegador do tablet, a anotação com caneta/dedo e a pinsa na tela sensível.

## Licenças de terceiros

- pdf.js — Apache License 2.0 (`vendor/LICENSE-pdfjs.txt`).
- mammoth.js — BSD 2-Clause (`vendor/LICENSE-mammoth.txt`).
- JSZip — MIT ou GPLv3, à escolha; usamos MIT (`vendor/LICENSE-jszip.txt`).
- pdf-lib — MIT (`vendor/LICENSE-pdflib.txt`).
