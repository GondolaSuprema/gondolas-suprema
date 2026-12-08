export const runtime = "nodejs";

import { requireUser, naoAutorizado } from "../../../lib/requireUser";
// Data de emissão no formato ISO com offset -03:00 (BRT).
// Motivo: `new Date().toISOString()` sempre retorna UTC (com Z), e à noite
// no Brasil isso vira o DIA SEGUINTE. A Focus NFe monta a chave da NFe com
// AAMM da data enviada, mas a SEFAZ valida o DV baseada no fuso local do
// emitente — divergência → erro 253 "Digito Verificador da chave de acesso
// composta invalida". Solução: enviar sempre com offset -03:00 explícito.
function dataEmissaoBRT() {
  const agora = new Date();
  const brt = new Date(agora.getTime() - 3 * 60 * 60 * 1000);
  return brt.toISOString().replace(/Z$/, "-03:00");
}

// Texto obrigatório nas notas de ME/EPP do Simples Nacional
// (Resolução CGSN 140/2018, art. 59, §4º, II). Vai em informações complementares.
const TEXTO_SIMPLES = "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL. NAO GERA DIREITO A CREDITO FISCAL DE IPI.";

// UF do destinatário. A Suprema vende para SC: estado vazio = "SC" (decisão do
// Ale, 8-dez-2026). Aceita sigla ou nome por extenso. Texto que não for estado
// segue como veio, para a Focus recusar em vez de sair SC sem ninguém ver.
const UFS = { ACRE: "AC", ALAGOAS: "AL", AMAPA: "AP", AMAZONAS: "AM", BAHIA: "BA", CEARA: "CE",
  "DISTRITO FEDERAL": "DF", "ESPIRITO SANTO": "ES", GOIAS: "GO", MARANHAO: "MA", "MATO GROSSO": "MT",
  "MATO GROSSO DO SUL": "MS", "MINAS GERAIS": "MG", PARA: "PA", PARAIBA: "PB", PARANA: "PR",
  PERNAMBUCO: "PE", PIAUI: "PI", "RIO DE JANEIRO": "RJ", "RIO GRANDE DO NORTE": "RN",
  "RIO GRANDE DO SUL": "RS", RONDONIA: "RO", RORAIMA: "RR", "SANTA CATARINA": "SC",
  "SAO PAULO": "SP", SERGIPE: "SE", TOCANTINS: "TO" };
function ufDestino(estado) {
  const t = String(estado || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .trim().toUpperCase().replace(/\s+/g, " ");
  if (!t) return "SC";
  if (/^[A-Z]{2}$/.test(t)) return t;
  return UFS[t] || t;
}

export async function POST(request) {
  const usuario = await requireUser(request);
  if (!usuario) return naoAutorizado();

  const body = await request.json();
  const { ordem, ambiente, acao, ref_cancelamento, justificativa, transportadora, ref_correcao, correcao, ref_devolucao, cfop_devolucao, natureza_operacao } = body;

  const TOKENS = {
    homologacao: process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO,
    producao: process.env.FOCUS_NFE_TOKEN_PRODUCAO,
  };

  const token = ambiente === "producao" ? TOKENS.producao : TOKENS.homologacao;
  if (!token) {
    return Response.json({
      success: false,
      mensagem: "Token Focus NFe nao configurado. Defina FOCUS_NFE_TOKEN_HOMOLOGACAO e FOCUS_NFE_TOKEN_PRODUCAO no ambiente.",
    }, { status: 500 });
  }
  const baseUrl = ambiente === "producao"
    ? "https://api.focusnfe.com.br/v2/nfe"
    : "https://homologacao.focusnfe.com.br/v2/nfe";
  const urlBase = ambiente === "producao"
    ? "https://api.focusnfe.com.br"
    : "https://homologacao.focusnfe.com.br";
  const authHeader = "Basic " + Buffer.from(token + ":").toString("base64");

  // CANCELAMENTO
  if (acao === "cancelar") {
    try {
      const response = await fetch(baseUrl + "/" + ref_cancelamento, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          "Authorization": authHeader,
        },
        body: JSON.stringify({ justificativa: justificativa || "Cancelamento solicitado pelo emitente" }),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch (e) {
        return Response.json({ success: false, mensagem: "Resposta: " + text.substring(0, 300) });
      }
      return Response.json({
        success: data.status === "cancelado",
        status: data.status,
        mensagem: data.mensagem_sefaz || data.mensagem || JSON.stringify(data),
      });
    } catch (error) {
      return Response.json({ success: false, mensagem: error.message });
    }
  }

  // CARTA DE CORRECAO ELETRONICA (CC-e) — corrige campos que a SEFAZ permite
  // alterar sem cancelar a nota (ex: dados do transportador, quantidade/peso
  // dos volumes), desde que nao mude valor, quantidade faturada ou as partes
  // envolvidas. Endpoint confirmado na doc Focus: POST /nfe/{ref}/carta_correcao.
  if (acao === "carta_correcao") {
    try {
      const response = await fetch(baseUrl + "/" + ref_correcao + "/carta_correcao", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": authHeader,
        },
        body: JSON.stringify({ correcao }),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch (e) {
        return Response.json({ success: false, mensagem: "Resposta: " + text.substring(0, 300) });
      }
      return Response.json({
        success: response.ok && !!data.numero_carta_correcao,
        status_sefaz: data.status_sefaz,
        mensagem: data.mensagem_sefaz || data.mensagem || JSON.stringify(data),
        numero_carta_correcao: data.numero_carta_correcao,
        url_pdf_carta_correcao: data.caminho_pdf_carta_correcao ? urlBase + data.caminho_pdf_carta_correcao : null,
        url_xml_carta_correcao: data.caminho_xml_carta_correcao ? urlBase + data.caminho_xml_carta_correcao : null,
      });
    } catch (error) {
      return Response.json({ success: false, mensagem: error.message });
    }
  }

  // DEVOLUCAO / ESTORNO — NF-e de ENTRADA (tipo_documento "0"), finalidade "3"
  // (nota de ajuste), referenciando a chave da nota original. Usada para estornar
  // uma NF-e que não pôde ser cancelada no prazo (regra SC: Consulta COPAT 58/2022).
  // CFOP, natureza e destinatário são PARAMETRIZADOS porque dependem da orientação
  // do contador (ex: 1201 p/ devolução de produção própria, 1202 p/ revenda).
  // Formato confirmado no dicionário oficial Focus: notas_referenciadas[].chave_nfe
  // (tag refNFe), finalidade_emissao=3, tipo_documento=0, informacoes_adicionais_fisco.
  if (acao === "devolucao") {
    const chaveRef = String(ref_devolucao || "").replace(/\D/g, "");
    if (chaveRef.length !== 44) {
      return Response.json({ success: false, mensagem: "chave da nota referenciada (ref_devolucao) invalida: precisa de 44 digitos" });
    }
    const cfopDev = String(cfop_devolucao || "").replace(/\D/g, "");
    if (!/^[123]\d{3}$/.test(cfopDev)) {
      return Response.json({ success: false, mensagem: "cfop_devolucao invalido: deve ser CFOP de ENTRADA (1xxx/2xxx), ex: 1201 ou 1202" });
    }
    if (!ordem || !Array.isArray(ordem.items) || ordem.items.length === 0 || !(Number(ordem.total) > 0)) {
      return Response.json({ success: false, mensagem: "ordem invalida: precisa de items e total > 0" });
    }
    const totalItensD = (ordem.items || []).reduce((s, it) => s + (it.total || 0), 0);
    const totalNfeD = ordem.total || 0;
    const produtosD = (ordem.items || []).map((item, i) => {
      let ncm = "94031000";
      const nome = (item.name || "").toLowerCase();
      if (nome.includes("mpp") || nome.includes("porta palete") || nome.includes("mini porta")) ncm = "73089090";
      const valorItem = totalItensD > 0 ? (item.total / totalItensD) * totalNfeD : item.total;
      return {
        numero_item: String(i + 1),
        codigo_produto: String(item.code || i + 1),
        descricao: item.name || "Produto",
        codigo_ncm: ncm,
        cfop: cfopDev,
        unidade_comercial: "UN",
        quantidade_comercial: String(item.qty || 1),
        valor_unitario_comercial: (valorItem / (item.qty || 1)).toFixed(4),
        valor_bruto: valorItem.toFixed(2),
        unidade_tributavel: "UN",
        quantidade_tributavel: String(item.qty || 1),
        valor_unitario_tributavel: (valorItem / (item.qty || 1)).toFixed(4),
        icms_origem: "0",
        icms_situacao_tributaria: "400",
        icms_base_calculo: "0.00",
        icms_valor: "0.00",
        pis_situacao_tributaria: "99",
        pis_base_calculo: "0.00",
        pis_aliquota_porcentual: "0.00",
        pis_valor: "0.00",
        cofins_situacao_tributaria: "99",
        cofins_base_calculo: "0.00",
        cofins_aliquota_porcentual: "0.00",
        cofins_valor: "0.00",
      };
    });
    const dataEmissaoD = dataEmissaoBRT();
    // Destinatário: por padrão a PRÓPRIA empresa (nota de entrada de estorno
    // "de si para si" — alinhado à regra VC02-50 da SEFAZ p/ devolução que
    // referencia NF-e de saída). Se destinatario_cliente=true, usa o cliente
    // original da ordem. A escolha é do contador — por isso vem no body.
    const destCliente = body.destinatario_cliente === true;
    const docClienteD = (ordem.client?.cnpj || "").replace(/\D/g, "");
    const isClienteCpfD = docClienteD.length === 11;
    const ufDestD = destCliente ? ufDestino(ordem.client?.estado) : "SC";
    const nfeD = {
      data_emissao: dataEmissaoD,
      data_entrada_saida: dataEmissaoD,
      natureza_operacao: (natureza_operacao || "Estorno de NF-e nao cancelada no prazo legal").slice(0, 60),
      tipo_documento: "0",
      finalidade_emissao: "3",
      local_destino: ufDestD === "SC" ? "1" : "2",
      consumidor_final: "0",
      presenca_comprador: "0",
      cnpj_emitente: "46996687000168",
      nome_emitente: "GONDOLAS SUPREMA LTDA",
      nome_fantasia_emitente: "Gondolas Suprema",
      inscricao_estadual_emitente: "261775430",
      regime_tributario_emitente: "1",
      logradouro_emitente: "Rua Jose Cosme Pamplona",
      numero_emitente: "1700",
      bairro_emitente: "Bela Vista",
      municipio_emitente: "Palhoca",
      uf_emitente: "SC",
      cep_emitente: "88132700",
      codigo_municipio_emitente: "4211900",
      telefone_emitente: "48988741847",
      notas_referenciadas: [{ chave_nfe: chaveRef }],
      informacoes_adicionais_fisco: (justificativa || "NF-e de ajuste/estorno de NF-e nao cancelada no prazo legal.").slice(0, 2000),
      informacoes_adicionais_contribuinte: TEXTO_SIMPLES,
      items: produtosD,
      modalidade_frete: "9",
      valor_produtos: totalNfeD.toFixed(2),
      valor_total: totalNfeD.toFixed(2),
      formas_pagamento: [{ forma_pagamento: "90" }],
    };
    if (destCliente) {
      Object.assign(nfeD, isClienteCpfD ? { cpf_destinatario: docClienteD } : { cnpj_destinatario: docClienteD });
      nfeD.nome_destinatario = ordem.client?.empresa || "Destinatario";
      nfeD.logradouro_destinatario = ordem.client?.endereco || "Nao informado";
      nfeD.numero_destinatario = ordem.client?.numero || "SN";
      nfeD.bairro_destinatario = ordem.client?.bairro || "Nao informado";
      nfeD.municipio_destinatario = ordem.client?.cidade || "Nao informado";
      nfeD.uf_destinatario = ufDestD;
      nfeD.cep_destinatario = ((ordem.client?.cep || "").replace(/\D/g, "").padStart(8, "0")).slice(0, 8) || "00000000";
      const ieRawD = String(ordem.client?.ie || "").trim().toUpperCase();
      const ieLimpaD = ieRawD.replace(/\D/g, "");
      if (!isClienteCpfD && ieLimpaD && !ieRawD.startsWith("ISENT")) {
        nfeD.indicador_inscricao_estadual_destinatario = "1";
        nfeD.inscricao_estadual_destinatario = ieLimpaD;
      } else {
        nfeD.indicador_inscricao_estadual_destinatario = isClienteCpfD ? "9" : (ieRawD.startsWith("ISENT") ? "2" : "9");
      }
    } else {
      nfeD.cnpj_destinatario = "46996687000168";
      nfeD.nome_destinatario = "GONDOLAS SUPREMA LTDA";
      nfeD.logradouro_destinatario = "Rua Jose Cosme Pamplona";
      nfeD.numero_destinatario = "1700";
      nfeD.bairro_destinatario = "Bela Vista";
      nfeD.municipio_destinatario = "Palhoca";
      nfeD.uf_destinatario = "SC";
      nfeD.cep_destinatario = "88132700";
      nfeD.indicador_inscricao_estadual_destinatario = "1";
      nfeD.inscricao_estadual_destinatario = "261775430";
    }
    // Idempotência: ref derivado da chave referenciada (não de Date.now()), para
    // que um retry/timeout NUNCA gere uma 2ª nota de estorno — a Focus devolve a
    // mesma nota se o ref já existir autorizado. ("dev_" + 44 digitos = 48 chars)
    const refD = "dev_" + chaveRef;
    try {
      const response = await fetch(baseUrl + "?ref=" + refD, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": authHeader },
        body: JSON.stringify(nfeD),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch (e) {
        return Response.json({ success: false, status: "erro_parse", mensagem: "Resposta: " + text.substring(0, 400) });
      }
      if (data.status === "autorizado" || data.status_sefaz === "100") {
        return Response.json({
          success: true, status: data.status, numero: data.numero, chave: data.chave_nfe,
          url_danfe: data.caminho_danfe ? urlBase + data.caminho_danfe : null,
          url_xml: data.caminho_xml_nota_fiscal ? urlBase + data.caminho_xml_nota_fiscal : null, ref: refD,
        });
      } else if (data.status === "processando_autorizacao") {
        await new Promise(function(r) { setTimeout(r, 5000); });
        const ck = await fetch(baseUrl + "/" + refD, { headers: { "Authorization": authHeader } });
        const ckData = JSON.parse(await ck.text());
        return Response.json({
          success: ckData.status === "autorizado", status: ckData.status, numero: ckData.numero, chave: ckData.chave_nfe,
          url_danfe: ckData.caminho_danfe ? urlBase + ckData.caminho_danfe : null,
          url_xml: ckData.caminho_xml_nota_fiscal ? urlBase + ckData.caminho_xml_nota_fiscal : null,
          mensagem: ckData.mensagem_sefaz, ref: refD,
        });
      } else {
        return Response.json({
          success: false, status: data.status || "erro",
          mensagem: data.mensagem_sefaz || data.mensagem || JSON.stringify(data),
          erros: data.erros || data.erros_validacao || null, ref: refD,
        });
      }
    } catch (error) {
      return Response.json({ success: false, status: "erro", mensagem: error.message });
    }
  }

  // EMISSAO
  // CFOP de produção própria (orientação do contador, 23-jul-2026):
  //   - Dentro de SC → 5101. PF e PJ usam o MESMO código: dentro do estado não
  //     existe distinção entre contribuinte e não contribuinte.
  //   - Fora de SC, destinatário CONTRIBUINTE (PJ com IE) → 6101
  //   - Fora de SC, destinatário NÃO CONTRIBUINTE (pessoa física/CPF, ou PJ
  //     isenta/sem IE) → 6107. Nesse caso incide DIFAL.
  // Antes era 5102/6102 (revenda de mercadoria de terceiros).
  const docDest = (ordem.client?.cnpj || "").replace(/\D/g, "");
  const destEhCpf = docDest.length === 11;
  const ieDest = String(ordem.client?.ie || "").trim().toUpperCase();
  const ieDestLimpa = ieDest.replace(/\D/g, "");
  // Contribuinte = PJ com inscrição estadual numérica preenchida (e não ISENTO).
  // Mesma regra usada mais abaixo no indicador_inscricao_estadual_destinatario.
  const destEhContribuinte = !destEhCpf && !!ieDestLimpa && !ieDest.startsWith("ISENT");
  // UF do destinatário: a Suprema vende para SC. Ficha sem estado = SC (decisão
  // do Ale, 8-dez-2026). Antes, estado vazio dava CFOP 6107 com UF SC na nota.
  const ufDest = ufDestino(ordem.client?.estado);
  const dentroSC = ufDest === "SC";
  const cfop = dentroSC ? "5101" : (destEhContribuinte ? "6101" : "6107");

  // Frete: a Suprema entrega com veículo próprio (modalidade 3) e o frete já
  // está DENTRO do total do pedido (total = itens − desconto + markup + frete).
  // Na nota ele vai no campo próprio (valor_frete / vFrete) e os itens são
  // rateados sobre (total − frete). O valor total da nota não muda.
  const totalItens = (ordem.items || []).reduce((s, it) => s + (Number(it.total) || 0), 0);
  const centavos = (v) => Math.round((Number(v) || 0) * 100);
  const totalCent = centavos(ordem.total);
  const freteCent = centavos(ordem.frete);
  // Trava: valores que não fecham viram erro aqui, sem chamar a Focus. Antes a
  // SEFAZ recusava; com o rateio novo uma nota de valor errado poderia sair.
  if (!(totalCent > 0)) {
    return Response.json({ success: false, status: "erro", mensagem: "Pedido sem valor total. Confira o pedido antes de emitir." });
  }
  if (freteCent < 0 || freteCent >= totalCent) {
    return Response.json({ success: false, status: "erro", mensagem: "Frete do pedido (R$ " + (freteCent / 100).toFixed(2) + ") não pode ser maior ou igual ao total (R$ " + (totalCent / 100).toFixed(2) + ")." });
  }
  const produtosCent = totalCent - freteCent;

  // Rateio em centavos: cada item arredondado; a sobra vai para o último item,
  // para a soma dos itens bater exatamente com valor_produtos.
  const lista = ordem.items || [];
  const valoresCent = lista.map((item) => totalItens > 0
    ? Math.round(((Number(item.total) || 0) / totalItens) * produtosCent)
    : centavos(item.total));
  if (valoresCent.length && totalItens > 0) {
    const soma = valoresCent.reduce((a, b) => a + b, 0);
    valoresCent[valoresCent.length - 1] += produtosCent - soma;
  }
  const somaItensCent = valoresCent.reduce((a, b) => a + b, 0);
  const totalNfeCent = somaItensCent + freteCent;
  if (valoresCent.some((v) => v < 0)) {
    return Response.json({ success: false, status: "erro", mensagem: "Há item com valor negativo no pedido. A nota não aceita item negativo: lance o desconto no pedido, não como item." });
  }
  if (!lista.length || totalNfeCent !== totalCent) {
    return Response.json({ success: false, status: "erro", mensagem: "Os itens não fecham com o total do pedido (itens + frete = R$ " + (totalNfeCent / 100).toFixed(2) + ", pedido = R$ " + (totalCent / 100).toFixed(2) + "). Confira os itens antes de emitir." });
  }
  const totalNfe = totalNfeCent / 100;

  // Frete por item: a SEFAZ exige que o frete do total seja a soma do frete dos
  // itens (rejeição 535). Rateado pelo valor de cada item; sobra no último.
  const freteItemCent = valoresCent.map((v) => somaItensCent > 0 ? Math.round((v / somaItensCent) * freteCent) : 0);
  if (freteCent > 0 && freteItemCent.length) {
    const somaF = freteItemCent.reduce((a, b) => a + b, 0);
    freteItemCent[freteItemCent.length - 1] += freteCent - somaF;
  }

  const produtos = lista.map((item, i) => {
    let ncm = "94031000";
    const nome = (item.name || "").toLowerCase();
    if (nome.includes("mpp") || nome.includes("porta palete") || nome.includes("mini porta")) {
      ncm = "73089090";
    }

    const valorItem = valoresCent[i] / 100;

    return {
      numero_item: String(i + 1),
      codigo_produto: String(item.code || i + 1),
      descricao: item.name || "Produto",
      codigo_ncm: ncm,
      cfop: cfop,
      unidade_comercial: "UN",
      quantidade_comercial: String(item.qty || 1),
      // 10 casas (limite da Focus/SEFAZ) para unitário × quantidade bater com valor_bruto
      valor_unitario_comercial: (valorItem / (item.qty || 1)).toFixed(10),
      valor_bruto: valorItem.toFixed(2),
      unidade_tributavel: "UN",
      quantidade_tributavel: String(item.qty || 1),
      valor_unitario_tributavel: (valorItem / (item.qty || 1)).toFixed(10),
      ...(freteItemCent[i] > 0 ? { valor_frete: (freteItemCent[i] / 100).toFixed(2) } : {}),
      icms_origem: "0",
      icms_situacao_tributaria: "400",
      icms_base_calculo: "0.00",
      icms_valor: "0.00",
      pis_situacao_tributaria: "99",
      pis_base_calculo: "0.00",
      pis_aliquota_porcentual: "0.00",
      pis_valor: "0.00",
      cofins_situacao_tributaria: "99",
      cofins_base_calculo: "0.00",
      cofins_aliquota_porcentual: "0.00",
      cofins_valor: "0.00",
    };
  });

  const docCliente = (ordem.client?.cnpj || "").replace(/\D/g, "");
  const isClienteCpf = docCliente.length === 11;

  const dataEmissao = dataEmissaoBRT();
  const nfe = {
    data_emissao: dataEmissao,
    data_entrada_saida: dataEmissao,
    natureza_operacao: "Venda",
    forma_pagamento: "0",
    tipo_documento: "1",
    local_destino: dentroSC ? "1" : "2",
    finalidade_emissao: "1",
    consumidor_final: "1",
    presenca_comprador: "0",
    cnpj_emitente: "46996687000168",
    nome_emitente: "GONDOLAS SUPREMA LTDA",
    nome_fantasia_emitente: "Gondolas Suprema",
    inscricao_estadual_emitente: "261775430",
    regime_tributario_emitente: "1",
    logradouro_emitente: "Rua Jose Cosme Pamplona",
    numero_emitente: "1700",
    bairro_emitente: "Bela Vista",
    municipio_emitente: "Palhoca",
    uf_emitente: "SC",
    cep_emitente: "88132700",
    codigo_municipio_emitente: "4211900",
    telefone_emitente: "48988741847",
    ...(isClienteCpf
      ? { cpf_destinatario: docCliente }
      : { cnpj_destinatario: docCliente }),
    nome_destinatario: ordem.client?.empresa || "Consumidor",
    logradouro_destinatario: ordem.client?.endereco || "Nao informado",
    numero_destinatario: ordem.client?.numero || "SN",
    bairro_destinatario: ordem.client?.bairro || "Nao informado",
    municipio_destinatario: ordem.client?.cidade || "Nao informado",
    uf_destinatario: ufDest,
    cep_destinatario: ((ordem.client?.cep || "").replace(/\D/g, "").padStart(8, "0")).slice(0, 8) || "00000000",
    // Inscricao Estadual: se cliente é PJ e a ficha tem IE preenchida, manda
    // indicador "1" (contribuinte) + IE. Se for "ISENTO" / vazio / PF, indicador "9".
    // SEFAZ rejeita NF-e com destinatario PJ sem IE quando o indicador eh 1.
    ...(function() {
      if (isClienteCpf) return { indicador_inscricao_estadual_destinatario: "9" };
      const ieRaw = String(ordem.client?.ie || "").trim().toUpperCase();
      if (!ieRaw || ieRaw === "ISENTO" || ieRaw === "ISENTA") {
        return { indicador_inscricao_estadual_destinatario: ieRaw.startsWith("ISENT") ? "2" : "9" };
      }
      const ieLimpa = ieRaw.replace(/\D/g, "");
      if (!ieLimpa) return { indicador_inscricao_estadual_destinatario: "9" };
      return {
        indicador_inscricao_estadual_destinatario: "1",
        inscricao_estadual_destinatario: ieLimpa,
      };
    })(),
    telefone_destinatario: (ordem.client?.telefone || "").replace(/\D/g, ""),
    email_destinatario: ordem.client?.email || "",
    items: produtos,
    modalidade_frete: "3",
    ...(freteCent > 0 ? { valor_frete: (freteCent / 100).toFixed(2) } : {}),
    valor_produtos: (somaItensCent / 100).toFixed(2),
    valor_total: totalNfe.toFixed(2),
    // Texto obrigatório do Simples Nacional (Res. CGSN 140/2018, art. 59, §4º, II)
    informacoes_adicionais_contribuinte: TEXTO_SIMPLES,
    formas_pagamento: [{
      forma_pagamento: "99",
      valor_pagamento: totalNfe.toFixed(2),
    }],
  };

  // Transportadora (grupo Transporte da NFe) — só entra quando o envio é
  // feito por transportadora. modalidade_frete: "0" = CIF (emitente paga),
  // "1" = FOB (destinatário paga) — sobrescreve o default "3" (transporte
  // próprio) usado quando a Suprema mesma entrega e monta.
  // ⚠️ Nomes de campo (nome_transportador, cnpj_transportador, etc.) seguem o
  // mesmo padrão "atributo_entidade" já confirmado nos campos de destinatario/
  // emitente desta rota — não confirmados 1:1 na doc da Focus (indisponível
  // no momento da implementação). Testar em homologação antes de confiar 100%
  // em produção; se a Focus rejeitar por nome de campo, o erro virá explícito.
  if (transportadora && transportadora.nome) {
    const docTransp = (transportadora.documento || "").replace(/\D/g, "");
    const transpIsCpf = docTransp.length === 11;
    nfe.modalidade_frete = transportadora.frete_modalidade === "1" ? "1" : "0";
    nfe.nome_transportador = transportadora.nome;
    if (docTransp) {
      if (transpIsCpf) nfe.cpf_transportador = docTransp;
      else nfe.cnpj_transportador = docTransp;
    }
    if (transportadora.ie) nfe.inscricao_estadual_transportador = String(transportadora.ie).replace(/\D/g, "");
    if (transportadora.endereco) nfe.endereco_transportador = transportadora.endereco;
    if (transportadora.municipio) nfe.municipio_transportador = transportadora.municipio;
    if (transportadora.uf) nfe.uf_transportador = String(transportadora.uf).toUpperCase();
    // Volumes vão num ARRAY "volumes" (tag XML vol) — nomes confirmados na doc
    // oficial de campos da Focus NFe (campos.focusnfe.com.br/nfe/): cada volume
    // tem quantidade (qVol), especie (esp), peso_liquido (pesoL) e peso_bruto
    // (pesoB). Os campos planos antigos (quantidade_volumes/peso_bruto_volumes)
    // NÃO existem na API — por isso a caixa de volumes não saía na DANFE.
    const qtd = Number(transportadora.quantidade) || 1;
    const pesoB = Number(transportadora.peso_bruto) || 0;
    const pesoL = Number(transportadora.peso_liquido) || 0;
    nfe.volumes = [{
      quantidade: String(Math.max(1, Math.round(qtd))),
      especie: "Volume",
      peso_liquido: pesoL.toFixed(3),
      peso_bruto: pesoB.toFixed(3),
    }];
  }

  const ref = "nfe_" + Date.now();

  try {
    const response = await fetch(baseUrl + "?ref=" + ref, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": authHeader,
      },
      body: JSON.stringify(nfe),
    });

    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return Response.json({
        success: false,
        status: "erro_parse",
        mensagem: "Resposta da API: " + text.substring(0, 300),
      });
    }

    if (data.status === "autorizado" || data.status_sefaz === "100") {
      return Response.json({
        success: true,
        status: data.status,
        numero: data.numero,
        chave: data.chave_nfe,
        url_danfe: data.caminho_danfe ? urlBase + data.caminho_danfe : null,
        url_xml: data.caminho_xml_nota_fiscal ? urlBase + data.caminho_xml_nota_fiscal : null,
        ref: ref,
      });
    } else if (data.status === "processando_autorizacao") {
      await new Promise(function(r) { setTimeout(r, 5000); });
      const checkResponse = await fetch(baseUrl + "/" + ref, {
        headers: { "Authorization": authHeader },
      });
      const checkText = await checkResponse.text();
      let checkData;
      try {
        checkData = JSON.parse(checkText);
      } catch (e) {
        return Response.json({
          success: false,
          status: "erro_parse",
          mensagem: "Resposta consulta: " + checkText.substring(0, 300),
        });
      }
      return Response.json({
        success: checkData.status === "autorizado",
        status: checkData.status,
        numero: checkData.numero,
        chave: checkData.chave_nfe,
        url_danfe: checkData.caminho_danfe ? urlBase + checkData.caminho_danfe : null,
        url_xml: checkData.caminho_xml_nota_fiscal ? urlBase + checkData.caminho_xml_nota_fiscal : null,
        mensagem: checkData.mensagem_sefaz,
        ref: ref,
      });
    } else {
      return Response.json({
        success: false,
        status: data.status || "erro",
        mensagem: data.mensagem_sefaz || data.mensagem || JSON.stringify(data),
        erros: data.erros || data.erros_validacao || null,
        ref: ref,
      });
    }
  } catch (error) {
    return Response.json({
      success: false,
      status: "erro",
      mensagem: error.message,
    });
  }
}
