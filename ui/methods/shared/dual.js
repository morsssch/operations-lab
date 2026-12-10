// Общие функции двойственности и метод Гаусса–Жордана

function lpCreateDualModel(problem) {
  const isMax = problem.sense === 'max';
  const varCount = problem.objective.length;
  const rowCount = problem.bounds.length;

  const columns = Array.from({ length: varCount }, (_, j) => (
    Array.from({ length: rowCount }, (_, i) => problem.constraints[i][j])
  ));
  const names = Array.from({ length: rowCount }, (_, i) => `y${i + 1}`);
  const defaultRelation = isMax ? '>=' : '<=';
  const freeSet = new Set(problem.free || []);
  const relations = Array.from({ length: varCount }, (_, j) => (freeSet.has(j) ? '=' : defaultRelation));

  const domains = problem.relations.map(sign => {
    if (sign === '=') return null;
    return (sign === '<=') === isMax ? '>=' : '<=';
  });

  const inequalities = columns.map((col, j) => (
    `${labReports.linear(col, names)} ${relations[j]} ${problem.objective[j]}`
  ));
  const signConditions = domains.map((dom, i) => (
    `${names[i]} ${dom ? dom + ' 0' : 'любого знака'}`
  ));

  const statement = [
    `g(y) = ${labReports.linear(problem.bounds, names)} → ${isMax ? 'min' : 'max'}`,
    ...inequalities,
    signConditions.join(', '),
  ];

  return { columns, domains, relation: defaultRelation, relations, names, statement };
}

function lpCheckDualPoint(problem, model, point) {
  let valid = true;
  const constraints = model.columns.map((col, j) => {
    const left = lpTableau.dot(col, point);
    const right = problem.objective[j];
    const relation = model.relations ? model.relations[j] : model.relation;
    const ok = lpTableau.checkRelation(left, relation, right);
    if (!ok) valid = false;
    return { left, right, relation, valid: ok };
  });

  const signs = point.map((val, i) => {
    const relation = model.domains[i];
    const ok = relation === null || lpTableau.checkRelation(val, relation, labMath.zero);
    if (!ok) valid = false;
    return { value: val, relation, valid: ok };
  });

  return { constraints, signs, valid };
}

function lpReduceMatrix(rows, varCount) {
  const matrix = rows.map(row => row.slice());
  const pivots = [];

  for (let col = 0; col < varCount; col += 1) {
    const nextRow = pivots.length;
    let foundRow = -1;
    for (let r = nextRow; r < matrix.length; r += 1) {
      if (matrix[r][col].sign !== 0) {
        foundRow = r;
        break;
      }
    }
    if (foundRow === -1) continue;

    [matrix[nextRow], matrix[foundRow]] = [matrix[foundRow], matrix[nextRow]];

    const pivot = matrix[nextRow][col];
    matrix[nextRow] = matrix[nextRow].map(val => val.over(pivot));

    for (let r = 0; r < matrix.length; r += 1) {
      if (r === nextRow) continue;
      const factor = matrix[r][col];
      if (!factor.sign) continue;
      matrix[r] = matrix[r].map((val, c) => val.minus(factor.times(matrix[nextRow][c])));
    }
    pivots.push(col);
  }

  return { matrix, pivots };
}

function lpSolveEquations(rows, varCount) {
  const { matrix, pivots } = lpReduceMatrix(rows, varCount);
  let consistent = true;
  for (let r = pivots.length; r < matrix.length; r += 1) {
    if (matrix[r][varCount].sign !== 0) {
      consistent = false;
      break;
    }
  }

  const solution = Array.from({ length: varCount }, () => labMath.zero);
  for (let i = 0; i < pivots.length; i += 1) {
    solution[pivots[i]] = matrix[i][varCount];
  }

  return { matrix, pivots, consistent, solution };
}

globalThis.lpDual = {
  createModel: lpCreateDualModel,
  checkPoint: lpCheckDualPoint,
  reduceMatrix: lpReduceMatrix,
  solveEquations: lpSolveEquations,
};
