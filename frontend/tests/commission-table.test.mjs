import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildApplyTargetsForStage,
  buildServiceCommissionTable,
  resolveEffectiveCommissionRule,
  summarizeCommissionRulesByStage,
} from '../src/pages/petshop/commission-service-table.ts';

const baseStages = [
  { key: 'checked_in', label: 'Check-in', trackProfessional: false },
  { key: 'bathing', label: 'Banho', trackProfessional: true },
  { key: 'grooming', label: 'Tosa', trackProfessional: true },
  { key: 'finishing', label: 'Finalização', trackProfessional: true },
  { key: 'ready', label: 'Pronto', trackProfessional: false },
];

const operators = [
  { id: 'op-sara', name: 'Sara' },
  { id: 'op-bruno', name: 'Bruno' },
];

const banhoService = {
  id: 'svc-banho',
  name: 'Banho',
  serviceType: 'INDIVIDUAL',
  category: 'Banho',
  durationMinutes: 60,
  price: 60,
  color: '#0d9488',
  active: true,
  customStages: ['checked_in', 'bathing', 'finishing', 'ready'],
  pricingRules: [
    { species: 'dog', size: 'small', coatType: 'all', price: 60 },
    { species: 'dog', size: 'large', coatType: 'all', price: 100 },
  ],
};

const tosaService = {
  id: 'svc-tosa',
  name: 'Tosa Higiênica',
  serviceType: 'INDIVIDUAL',
  category: 'Tosa',
  durationMinutes: 45,
  price: 50,
  color: '#7c3aed',
  active: true,
  commissionOnAdd: true,
  commissionAmount: 10,
  customStages: ['checked_in', 'grooming', 'finishing', 'ready'],
  pricingRules: [],
};

const comboService = {
  id: 'svc-combo',
  name: 'Banho + Tosa Combo',
  serviceType: 'COMBO',
  category: 'Combo',
  durationMinutes: 90,
  price: 100,
  color: '#0d9488',
  active: true,
  comboItems: [
    { componentServiceId: 'svc-banho', componentService: banhoService, quantity: 1 },
    { componentServiceId: 'svc-tosa', componentService: tosaService, quantity: 1 },
  ],
};

const rules = [
  { id: 'r-geral-banho', stageKey: 'bathing', serviceId: null, operatorId: null, size: 'all', kind: 'FIXED', value: '5.00', version: 1 },
  { id: 'r-sara-banho-g', stageKey: 'bathing', serviceId: 'svc-banho', operatorId: 'op-sara', size: 'large', kind: 'PERCENT', value: '25', version: 1 },
  { id: 'r-tosa-pct', stageKey: 'grooming', serviceId: 'svc-tosa', operatorId: null, size: 'all', kind: 'PERCENT', value: '30', version: 1 },
  { id: 'r-addon-tosa', stageKey: 'service_added', serviceId: 'svc-tosa', operatorId: null, size: 'all', kind: 'FIXED', value: '10.00', version: 1 },
  { id: 'r-combo-direct', stageKey: 'bathing', serviceId: 'svc-combo', operatorId: null, size: 'all', kind: 'FIXED', value: '99.00', version: 1 },
];

test('resolve regras e precedência exata ao simular profissional e porte (Sara + Porte G)', () => {
  const winnerSaraG = resolveEffectiveCommissionRule(rules, 'bathing', 'svc-banho', 'op-sara', 'large');
  assert.equal(winnerSaraG?.id, 'r-sara-banho-g');

  const fallbackBrunoG = resolveEffectiveCommissionRule(rules, 'bathing', 'svc-banho', 'op-bruno', 'large');
  assert.equal(fallbackBrunoG?.id, 'r-geral-banho');

  // Regra de inclusão extra (service_added) nunca vaza para outros serviços
  const addonForBanho = resolveEffectiveCommissionRule(rules, 'service_added', 'svc-banho', null, 'all');
  assert.equal(addonForBanho, undefined);
  const addonForTosa = resolveEffectiveCommissionRule(rules, 'service_added', 'svc-tosa', null, 'all');
  assert.equal(addonForTosa?.id, 'r-addon-tosa');
});

test('mapeia serviços individuais e combos empilhados calculando simulação em R$ e rateio de combo', () => {
  const table = buildServiceCommissionTable({
    services: [banhoService, tosaService, comboService],
    rules,
    operators,
    stages: baseStages,
    operatorId: 'op-sara',
    size: 'large',
  });

  assert.equal(table.length, 3);
  const banhoRow = table.find(r => r.serviceId === 'svc-banho');
  assert.ok(banhoRow);
  assert.equal(banhoRow.minPrice, 100);
  const banhoStage = banhoRow.stageEntries.find(e => e.stageKey === 'bathing');
  assert.equal(banhoStage?.effectiveRule?.formattedValue, '25%');
  assert.equal(banhoStage?.effectiveRule?.estimatedPayoutMin, 25);

  const tosaRow = table.find(r => r.serviceId === 'svc-tosa');
  assert.ok(tosaRow);
  const tosaAddonStage = tosaRow.stageEntries.find(e => e.stageKey === 'service_added');
  assert.equal(tosaAddonStage?.effectiveRule?.formattedValue, 'R$\u00a010,00');

  const comboRow = table.find(r => r.serviceId === 'svc-combo');
  assert.ok(comboRow);
  assert.equal(comboRow.serviceType, 'COMBO');
  assert.equal(comboRow.directRulesOnCombo.length, 1);
  // No Porte G: Banho pesa 100 e Tosa pesa 50 => ~67% Banho e ~33% Tosa sobre R$ 100
  const comboBath = comboRow.comboComponents.find(c => c.componentId === 'svc-banho');
  assert.ok(comboBath);
  assert.equal(comboBath.sharePercent, 67);
});

test('filtra serviços por busca e por "Só serviços com comissão"', () => {
  const inactiveRulesTable = buildServiceCommissionTable({
    services: [banhoService, { ...tosaService, id: 'svc-sem-regra', name: 'Corte de Unha', commissionOnAdd: false, customStages: ['checked_in', 'finishing', 'ready'] }],
    rules: rules.filter(r => r.stageKey !== 'finishing'),
    operators,
    stages: baseStages,
    onlyWithCommission: true,
  });

  assert.equal(inactiveRulesTable.some(r => r.serviceId === 'svc-banho'), true);
  assert.equal(inactiveRulesTable.some(r => r.serviceId === 'svc-sem-regra'), false);
});

test('ordena portes logicamente (Mini -> P -> M -> G -> GG) e oculta etapa implícita "banho" sem regra quando serviço usa Somente Tosa', () => {
  const onlyGroomingBathName = {
    id: 'svc-maquina',
    name: 'Banho + tosa na máquina',
    serviceType: 'INDIVIDUAL',
    category: 'Tosa',
    durationMinutes: 90,
    price: 70,
    color: '#0d9488',
    active: true,
    customStages: ['checked_in', 'grooming', 'finishing', 'ready'],
    pricingRules: [],
  };

  const unsortedSizeRules = [
    { id: 'r-gg', stageKey: 'grooming', serviceId: 'svc-maquina', operatorId: null, size: 'giant', kind: 'FIXED', value: '3.00', version: 1 },
    { id: 'r-p', stageKey: 'grooming', serviceId: 'svc-maquina', operatorId: null, size: 'small', kind: 'FIXED', value: '1.50', version: 1 },
    { id: 'r-mini', stageKey: 'grooming', serviceId: 'svc-maquina', operatorId: null, size: 'mini', kind: 'FIXED', value: '1.00', version: 1 },
    { id: 'r-g', stageKey: 'grooming', serviceId: 'svc-maquina', operatorId: null, size: 'large', kind: 'FIXED', value: '2.50', version: 1 },
    { id: 'r-m', stageKey: 'grooming', serviceId: 'svc-maquina', operatorId: null, size: 'medium', kind: 'FIXED', value: '2.00', version: 1 },
  ];

  const table = buildServiceCommissionTable({
    services: [onlyGroomingBathName],
    rules: unsortedSizeRules,
    operators,
    stages: baseStages,
  });

  const row = table[0];
  // Não deve exibir etapa Banho vazia porque o serviço está configurado como Somente Tosa sem regra de Banho
  assert.deepEqual(
    row.stageEntries.map(e => e.stageKey),
    ['grooming', 'finishing'],
  );
  const groomingRules = row.stageEntries[0].applicableRules;
  assert.deepEqual(
    groomingRules.map(r => r.size),
    ['mini', 'small', 'medium', 'large', 'giant'],
  );

  // Simulação aceita porte em português ('Pequeno') e encontra regra exata 'small'
  const ptSimulation = resolveEffectiveCommissionRule(unsortedSizeRules, 'grooming', 'svc-maquina', null, 'Pequeno');
  assert.equal(ptSimulation?.id, 'r-p');

  // Resumo por etapa agrupa regras específicas para o modal de Etapas da Loja sem perder porte/valores
  const stageSummary = summarizeCommissionRulesByStage({
    rules: unsortedSizeRules,
    services: [onlyGroomingBathName],
    operators,
    stages: baseStages,
  });
  assert.equal(stageSummary.grooming.generalRule, null);
  assert.equal(stageSummary.grooming.specificRulesCount, 5);
  assert.equal(stageSummary.grooming.serviceGroups[0].serviceName, 'Banho + tosa na máquina');
  assert.equal(stageSummary.grooming.serviceGroups[0].summaryText.includes('Mini: R$\u00a01,00'), true);
  assert.equal(stageSummary.grooming.serviceGroups[0].summaryText.includes('GG: R$\u00a03,00'), true);
});

test('agrupa perfis idênticos de comissão por etapa, identifica serviços descobertos e prepara destinos para "Aplicar nos demais"', () => {
  const svcHig = { ...banhoService, id: 'svc-hig', name: 'Banho + tosa higiênica', customStages: ['checked_in', 'bathing', 'finishing', 'ready'] };
  const svcMaq = { ...banhoService, id: 'svc-maq', name: 'Banho + tosa na máquina', customStages: ['checked_in', 'bathing', 'grooming', 'finishing', 'ready'] };
  const svcBebe = { ...banhoService, id: 'svc-bebe', name: 'Banho + tosa bebê', customStages: ['checked_in', 'bathing', 'grooming', 'ready'] };
  const svcSemBanho = { ...tosaService, id: 'svc-so-tosa', name: 'Tosa só tesoura', customStages: ['checked_in', 'grooming', 'ready'] };

  const sharedRules = [
    { id: 'h-mini', stageKey: 'bathing', serviceId: 'svc-hig', operatorId: null, size: 'mini', kind: 'FIXED', value: '0.50', version: 1 },
    { id: 'h-gg', stageKey: 'bathing', serviceId: 'svc-hig', operatorId: null, size: 'giant', kind: 'FIXED', value: '1.00', version: 1 },
    { id: 'm-mini', stageKey: 'bathing', serviceId: 'svc-maq', operatorId: null, size: 'mini', kind: 'FIXED', value: '0.50', version: 1 },
    { id: 'm-gg', stageKey: 'bathing', serviceId: 'svc-maq', operatorId: null, size: 'giant', kind: 'FIXED', value: '1.00', version: 1 },
  ];

  const summary = summarizeCommissionRulesByStage({
    rules: sharedRules,
    services: [svcHig, svcMaq, svcBebe, svcSemBanho, comboService],
    operators,
    stages: baseStages,
  });

  // Banho higiênica e máquina compartilham o mesmo perfil; bebê fica descoberto e combo não entra como individual
  assert.equal(summary.bathing.commissionProfiles.length, 1);
  assert.deepEqual(
    summary.bathing.commissionProfiles[0].effectiveServices.map(s => s.id),
    ['svc-hig', 'svc-maq'],
  );
  assert.equal(summary.bathing.commissionProfiles[0].remainingStageServicesCount, 1);
  assert.deepEqual(
    summary.bathing.uncoveredStageServices.map(s => s.id),
    ['svc-bebe'],
  );

  // Alvos para "Marcar / aplicar nos demais": serviços já ativos começam marcados (permite desmarcar) e elegíveis descobertos desmarcados
  const targets = buildApplyTargetsForStage({
    services: [svcHig, svcMaq, svcBebe, svcSemBanho, comboService],
    rules: sharedRules,
    operators,
    stages: baseStages,
    stageKey: 'bathing',
    operatorId: null,
    templateRules: summary.bathing.commissionProfiles[0].templateRules,
    sourceServiceIds: ['svc-hig'],
  });

  assert.equal(targets.some(t => t.serviceId === comboService.id), false);
  assert.equal(targets.find(t => t.serviceId === 'svc-hig')?.defaultSelected, true);
  assert.equal(targets.find(t => t.serviceId === 'svc-hig')?.alreadyAppliesPattern, true);
  assert.equal(targets.find(t => t.serviceId === 'svc-maq')?.hasSamePattern, true);
  assert.equal(targets.find(t => t.serviceId === 'svc-maq')?.defaultSelected, true);
  assert.equal(targets.find(t => t.serviceId === 'svc-bebe')?.usesStage, true);
  assert.equal(targets.find(t => t.serviceId === 'svc-bebe')?.defaultSelected, false);
  assert.equal(targets.find(t => t.serviceId === 'svc-so-tosa')?.usesStage, false);
  assert.equal(targets.find(t => t.serviceId === 'svc-so-tosa')?.defaultSelected, false);

  // Etapas sem flag explícita trackProfessional também mantêm bathing/grooming/finishing como elegíveis
  const summaryWithoutTrackField = summarizeCommissionRulesByStage({
    rules: sharedRules,
    services: [svcHig, svcMaq, svcBebe],
    operators,
    stages: [
      { key: 'checked_in', label: 'Check-in' },
      { key: 'bathing', label: 'Banho' },
      { key: 'ready', label: 'Pronto' },
    ],
  });
  assert.equal(summaryWithoutTrackField.bathing.eligibleStageServices.length, 3);
});
