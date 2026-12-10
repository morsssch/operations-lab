// Проверка заданного плана на оптимальность по теореме о дополняющей нежёсткости

const OPTIMALITY_STATUS_TEXT = {
  optimal: 'Заданный план оптимален.',
  basis_infeasible: 'Заданный план недопустим.',
  basis_not_optimal: 'Заданный план допустим, но не оптимален.',
};

function evaluatePrimalPlan(problem, plan) {
  return problem.constraints.map((row, i) => {
    const left = lpTableau.dot(row, plan);
    const right = problem.bounds[i];
    const relation = problem.relations[i];
    return {
      left,
      right,
      relation,
      valid: lpTableau.checkRelation(left, relation, right),
    };
  });
}

function buildComplementarySystem(problem, model, equalityCols, strictRows) {
  const equations = [];
  for (const colIndex of equalityCols) {
    equations.push([...model.columns[colIndex], problem.objective[colIndex]]);
  }
  for (const rowIndex of strictRows) {
    const row = model.names.map((_, col) => (col === rowIndex ? labMath.one : labMath.zero));
    row.push(labMath.zero);
    equations.push(row);
  }
  return equations;
}

function checkPlanOptimality(problem, plan) {
  const model = lpDual.createModel(problem);
  const primal = evaluatePrimalPlan(problem, plan);
  const freeSet = new Set(problem.free || []);

  // Проверяем знаки xj только для переменных с ограничением xj >= 0
  const negative = plan
    .map((v, i) => (!freeSet.has(i) && v.sign < 0 ? i : -1))
    .filter(i => i !== -1);

  if (negative.length > 0 || primal.some(item => !item.valid)) {
    return {
      model, plan, primal, negative,
      status: 'basis_infeasible',
      reason: 'Заданный план недопустим.',
    };
  }

  // J — номера положительных компонент плана; для свободных xj двойственные ограничения всегда равенства
  const positive = plan.map((v, i) => (v.sign > 0 ? i : -1)).filter(i => i !== -1);
  const equalityCols = [...new Set([...positive, ...freeSet])].sort((a, b) => a - b);
  const strict = primal
    .map((item, i) => (item.left.compare(item.right) !== 0 ? i : -1))
    .filter(i => i !== -1);

  const equations = buildComplementarySystem(problem, model, equalityCols, strict);
  const system = lpDual.solveEquations(equations, model.names.length);
  const primalValue = lpTableau.dot(problem.objective, plan);
  const details = { model, plan, primal, negative, positive, strict, equations, system, primalValue };

  if (!system.consistent) {
    return {
      ...details,
      status: 'basis_not_optimal',
      reason: 'Система условий дополняющей нежёсткости несовместна.',
    };
  }

  // Как в конспекте: если у СЛАУ бесконечно много решений (есть свободные y), строгую проверку не проводим
  const hasFreeVariables = system.pivots.length < model.names.length;
  if (hasFreeVariables) {
    return {
      ...details,
      infiniteSolutions: true,
      status: 'basis_not_optimal',
      reason: 'Система имеет бесконечно много решений; строгая проверка не выполняется без дополнительного метода.',
    };
  }

  const point = system.solution;
  const verification = lpDual.checkPoint(problem, model, point);
  const dualValue = lpTableau.dot(problem.bounds, point);
  const isOptimal = verification.valid && primalValue.compare(dualValue) === 0;
  const reason = isOptimal
    ? 'План допустим, двойственные условия выполнены и значения целей равны.'
    : 'Найденный двойственный вектор нарушает условия двойственной задачи.';

  return {
    ...details,
    point,
    verification,
    dualValue,
    status: isOptimal ? 'optimal' : 'basis_not_optimal',
    reason,
  };
}

function runOptimalityMethod(data) {
  const problem = labProblem.parseProblem(data);
  if (!Array.isArray(data.plan) || data.plan.length !== problem.objective.length) {
    throw new Error('Введите заданный план. Длина плана должна совпадать с числом переменных.');
  }

  const plan = data.plan.map((value, i) => labMath.number(value, `Заданный план, x${i + 1}`));
  const result = checkPlanOptimality(problem, plan);
  const yStrings = result.point ? result.point.map(String) : undefined;
  const valueString = result.status === 'optimal' ? String(result.primalValue) : null;

  return labReports.response(
    result.status,
    OPTIMALITY_STATUS_TEXT[result.status],
    labReports.optimalityReport(problem, result),
    { y: yStrings, value: valueString },
  );
}

globalThis.labOptimality = { run: runOptimalityMethod };
