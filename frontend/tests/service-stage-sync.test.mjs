import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldSyncServiceStages } from '../src/pages/petshop/service-stage-sync.ts';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

test('tela por funcionário envia recálculo prometido no payload de salvar regra', () => {
  const source = ts.createSourceFile('EmployeeCommissionModals.tsx', readFileSync(new URL('../src/pages/petshop/EmployeeCommissionModals.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const payloads = [];
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'api.post' && node.arguments[0]?.text === '/petshop/commissions/rules') payloads.push(node.arguments[1]);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(payloads.length, 1);
  const flag = payloads[0].properties.find(p => p.name?.getText(source) === 'recalculatePending');
  assert.equal(flag?.initializer.kind, ts.SyntaxKind.TrueKeyword);
});

for (const autoSyncOnSave of [false, true]) {
  for (const stagesEditedInSession of [false, true]) {
    for (const scheduledOpenCount of [0, 4]) {
      for (const driftedOpenCount of [0, 2]) {
        test(`auto=${autoSyncOnSave}, edited=${stagesEditedInSession}, open=${scheduledOpenCount}, drift=${driftedOpenCount}`, () => {
          const actual = shouldSyncServiceStages({ autoSyncOnSave, stagesEditedInSession, scheduledOpenCount, driftedOpenCount });
          if (!autoSyncOnSave) assert.equal(actual, false, 'respeita desmarcação');
          else if (driftedOpenCount) assert.equal(actual, true, 'corrige divergência mesmo sem edição e com contador geral desatualizado');
          else assert.equal(actual, stagesEditedInSession && scheduledOpenCount > 0, 'salvar apenas preço não sincroniza etapas');
        });
      }
    }
  }
}
