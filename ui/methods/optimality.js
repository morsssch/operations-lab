globalThis.labOptimality = (() => {
  const { zero, one, number } = labMath;
  const { parseProblem } = labProblem;
  const { linear, optimalityReport, response } = labReports;

  const MAX_STEPS = 300;
  const FLIPPED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

  const RESULT_MESSAGES = {
    optimal: 'Заданный план оптимален.',
    basis_infeasible: 'Заданный план недопустим.',
    basis_not_optimal: 'Заданный план допустим, но не оптимален.',
    limit: 'Достигнут предел поиска допустимого двойственного плана.',
  };

  function run(data) {
    const problem = parseProblem(data);
    if (!Array.isArray(data.plan) || data.plan.length !== problem.objective.length) {
      throw new Error('Введите заданный план. Длина плана должна совпадать с числом переменных.');
    }

    const plan = [];
    for (let i = 0; i < data.plan.length; i += 1) {
      plan.push(number(data.plan[i], `Заданный план, x${i + 1}`));
    }

    const result = checkPlanOptimality(problem, plan);
    const yStrings = result.point ? result.point.map(String) : undefined;
    const valueString = result.status === 'optimal' ? String(result.primalValue) : null;

    return response(result.status, RESULT_MESSAGES[result.status], optimalityReport(problem, result), {
      y: yStrings,
      value: valueString,
    });
  }

  // проверка плана на оптимальность по теореме о дополняющей нежесткости
  function checkPlanOptimality(problem, plan) {
    const model = buildDualModel(problem);

    // шаг 1 проверяем допустимость заданного плана x
    const primal = checkPrimalConstraints(problem, plan);
    const negative = findNegativeComponents(plan);

    const hasViolatedConstraint = primal.some(item => !item.valid);
    if (negative.length > 0 || hasViolatedConstraint) {
      return {
        model,
        plan,
        primal,
        negative,
        status: 'basis_infeasible',
        reason: 'Заданный план недопустим.',
      };
    }

    // шаг 2 находим множества J где xj больше 0 и I где неравенство строгое
    const positive = findPositiveComponents(plan);
    const strict = findStrictConstraints(primal);

    // шаг 3 составляем систему уравнений дополняющей нежесткости для вектора y
    const equations = buildComplementaryEquations(problem, model, positive, strict);
    const system = solveLinearSystem(equations, model.names.length);
    const primalValue = dotProduct(problem.objective, plan);

    const details = {
      model,
      plan,
      primal,
      negative,
      positive,
      strict,
      equations,
      system,
      primalValue,
    };

    if (!system.consistent) {
      return {
        ...details,
        status: 'basis_not_optimal',
        reason: 'Система условий дополняющей нежёсткости несовместна.',
      };
    }

    // шаг 4 проверяем найденный y в двойственной задаче
    let point = system.solution;
    let verification = checkDualVector(problem, model, point);
    const hasFreeVariables = system.pivots.length < model.names.length;
    const familySearch = hasFreeVariables && !verification.valid;

    // если в системе остались свободные переменные и нулевой вариант не подошел ищем допустимый y
    if (familySearch) {
      const candidate = searchFeasibleDualVector(problem, model, equations);
      if (candidate.status === 'limit') {
        return {
          ...details,
          familySearch,
          status: 'limit',
          reason: 'Достигнут предел поиска допустимого двойственного плана.',
        };
      }
      if (candidate.status !== 'optimal') {
        return {
          ...details,
          familySearch,
          point,
          verification,
          status: 'basis_not_optimal',
          reason: 'Ни одно решение системы не удовлетворяет всем условиям двойственной задачи.',
        };
      }

      point = candidate.point;
      verification = checkDualVector(problem, model, point);
    }

    // шаг 5 сравниваем значения прямой и двойственной целевых функций
    const dualValue = dotProduct(problem.bounds, point);
    const equalObjectives = primalValue.compare(dualValue) === 0;
    const isOptimal = verification.valid && equalObjectives;

    const reason = isOptimal
      ? 'План допустим, двойственные условия выполнены и значения целей равны.'
      : 'Найденный двойственный вектор нарушает условия двойственной задачи.';

    return {
      ...details,
      familySearch,
      point,
      verification,
      dualValue,
      status: isOptimal ? 'optimal' : 'basis_not_optimal',
      reason,
    };
  }

  function checkPrimalConstraints(problem, plan) {
    const result = [];
    for (let i = 0; i < problem.constraints.length; i += 1) {
      const left = dotProduct(problem.constraints[i], plan);
      const right = problem.bounds[i];
      const relation = problem.relations[i];
      result.push({
        left,
        right,
        relation,
        valid: checkRelation(left, relation, right),
      });
    }
    return result;
  }

  function findNegativeComponents(plan) {
    const result = [];
    for (let i = 0; i < plan.length; i += 1) {
      if (plan[i].sign < 0) {
        result.push(i);
      }
    }
    return result;
  }

  function findPositiveComponents(plan) {
    const result = [];
    for (let i = 0; i < plan.length; i += 1) {
      if (plan[i].sign > 0) {
        result.push(i);
      }
    }
    return result;
  }

  function findStrictConstraints(primal) {
    const result = [];
    for (let i = 0; i < primal.length; i += 1) {
      if (primal[i].left.compare(primal[i].right) !== 0) {
        result.push(i);
      }
    }
    return result;
  }

  function buildComplementaryEquations(problem, model, positive, strict) {
    const equations = [];

    // для каждого j из J двойственное ограничение превращается в равенство
    for (let i = 0; i < positive.length; i += 1) {
      const colIndex = positive[i];
      const row = model.columns[colIndex].slice();
      row.push(problem.objective[colIndex]);
      equations.push(row);
    }

    // для каждого i из I двойственная переменная yi равна нулю
    for (let k = 0; k < strict.length; k += 1) {
      const varIndex = strict[k];
      const row = [];
      for (let col = 0; col < model.names.length; col += 1) {
        row.push(col === varIndex ? one : zero);
      }
      row.push(zero);
      equations.push(row);
    }

    return equations;
  }

  // построение двойственной задачи по прямой
  function buildDualModel(problem) {
    const isMax = problem.sense === 'max';
    const varCount = problem.objective.length;
    const rowCount = problem.bounds.length;

    const columns = [];
    for (let j = 0; j < varCount; j += 1) {
      const col = [];
      for (let i = 0; i < rowCount; i += 1) {
        col.push(problem.constraints[i][j]);
      }
      columns.push(col);
    }

    const names = [];
    for (let i = 0; i < rowCount; i += 1) {
      names.push(`y${i + 1}`);
    }

    const relation = isMax ? '>=' : '<=';
    const domains = [];
    for (let i = 0; i < rowCount; i += 1) {
      const sign = problem.relations[i];
      if (sign === '=') {
        domains.push(null);
      } else if ((sign === '<=') === isMax) {
        domains.push('>=');
      } else {
        domains.push('<=');
      }
    }

    const inequalities = [];
    for (let j = 0; j < varCount; j += 1) {
      const leftText = linear(columns[j], names);
      inequalities.push(`${leftText} ${relation} ${problem.objective[j]}`);
    }

    const signConditions = [];
    for (let i = 0; i < rowCount; i += 1) {
      const cond = domains[i] ? domains[i] + ' 0' : 'любого знака';
      signConditions.push(`${names[i]} ${cond}`);
    }

    const statement = [
      `g(y) = ${linear(problem.bounds, names)} → ${isMax ? 'min' : 'max'}`,
      ...inequalities,
      signConditions.join(', '),
    ];

    return { columns, domains, relation, names, statement };
  }

  function checkDualVector(problem, model, point) {
    const constraints = [];
    let allConstraintsValid = true;
    for (let j = 0; j < model.columns.length; j += 1) {
      const left = dotProduct(model.columns[j], point);
      const right = problem.objective[j];
      const valid = checkRelation(left, model.relation, right);
      if (!valid) allConstraintsValid = false;
      constraints.push({ left, right, relation: model.relation, valid });
    }

    const signs = [];
    let allSignsValid = true;
    for (let i = 0; i < point.length; i += 1) {
      const relation = model.domains[i];
      const valid = relation === null || checkRelation(point[i], relation, zero);
      if (!valid) allSignsValid = false;
      signs.push({ value: point[i], relation, valid });
    }

    return {
      constraints,
      signs,
      valid: allConstraintsValid && allSignsValid,
    };
  }

  function checkRelation(left, relation, right) {
    const cmp = left.compare(right);
    if (relation === '=') return cmp === 0;
    if (relation === '<=') return cmp <= 0;
    return cmp >= 0;
  }

  // решение системы линейных уравнений методом гаусса
  function solveLinearSystem(rows, varCount) {
    const matrix = [];
    for (let i = 0; i < rows.length; i += 1) {
      matrix.push(rows[i].slice());
    }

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

      const temp = matrix[nextRow];
      matrix[nextRow] = matrix[foundRow];
      matrix[foundRow] = temp;

      const pivot = matrix[nextRow][col];
      for (let c = 0; c < matrix[nextRow].length; c += 1) {
        matrix[nextRow][c] = matrix[nextRow][c].over(pivot);
      }

      for (let r = 0; r < matrix.length; r += 1) {
        if (r === nextRow) continue;
        const factor = matrix[r][col];
        if (!factor.sign) continue;

        for (let c = 0; c < matrix[r].length; c += 1) {
          matrix[r][c] = matrix[r][c].minus(factor.times(matrix[nextRow][c]));
        }
      }
      pivots.push(col);
    }

    let consistent = true;
    for (let r = pivots.length; r < matrix.length; r += 1) {
      if (matrix[r][varCount].sign !== 0) {
        consistent = false;
        break;
      }
    }

    const solution = [];
    for (let col = 0; col < varCount; col += 1) {
      solution.push(zero);
    }
    for (let i = 0; i < pivots.length; i += 1) {
      solution[pivots[i]] = matrix[i][varCount];
    }

    return { matrix, pivots, consistent, solution };
  }

  // поиск допустимого вектора y при наличии свободных переменных через первую фазу миб
  function searchFeasibleDualVector(problem, model, equations) {
    const parts = [];
    for (let i = 0; i < model.domains.length; i += 1) {
      const sign = model.domains[i];
      if (sign === null) {
        parts.push({ row: i, factor: one });
        parts.push({ row: i, factor: one.negate() });
      } else if (sign === '>=') {
        parts.push({ row: i, factor: one });
      } else {
        parts.push({ row: i, factor: one.negate() });
      }
    }

    const constraints = [];
    const bounds = [];
    const relations = [];

    for (let j = 0; j < model.columns.length; j += 1) {
      constraints.push(convertDualRow(model.columns[j], parts));
      bounds.push(problem.objective[j]);
      relations.push(model.relation);
    }

    for (let i = 0; i < equations.length; i += 1) {
      const eq = equations[i];
      constraints.push(convertDualRow(eq, parts));
      bounds.push(eq[eq.length - 1]);
      relations.push('=');
    }

    const phaseOne = runPhaseOneFeasibility({
      originalWidth: parts.length,
      constraints,
      bounds,
      relations,
    });
    if (phaseOne.status !== 'optimal') {
      return { status: phaseOne.status };
    }

    const point = [];
    for (let i = 0; i < model.names.length; i += 1) {
      point.push(zero);
    }

    const values = phaseOne.table.extractPoint();
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      point[part.row] = point[part.row].plus(values[i].times(part.factor));
    }

    return { status: 'optimal', point };
  }

  function convertDualRow(row, parts) {
    const converted = [];
    for (let i = 0; i < parts.length; i += 1) {
      converted.push(row[parts[i].row].times(parts[i].factor));
    }
    return converted;
  }

  function runPhaseOneFeasibility(subproblem) {
    const table = buildPhaseOneTableau(subproblem);
    if (table.artificial.size === 0) {
      return { table, status: 'optimal' };
    }

    const status = optimizePhaseOne(table);
    if (status !== 'optimal') {
      return { table, status: 'limit' };
    }

    const isFeasible = table.calculateObjective().sign === 0;
    return {
      table,
      status: isFeasible ? 'optimal' : 'infeasible',
    };
  }

  function optimizePhaseOne(table) {
    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const estimates = table.calculateEstimates();
      const negativeColumns = [];
      for (let i = 0; i < table.nonbasic.length; i += 1) {
        const col = table.nonbasic[i];
        if (!table.artificial.has(col) && estimates[col].sign < 0) {
          negativeColumns.push(col);
        }
      }

      if (negativeColumns.length === 0) return 'optimal';
      if (step === MAX_STEPS) break;

      const copy = table.basic.slice().sort((a, b) => a - b);
      const key = copy.join(',');
      if (!useBlandRule && visitedBases.has(key)) {
        useBlandRule = true;
      }
      visitedBases.add(key);

      let pivotCol = negativeColumns[0];
      for (let i = 1; i < negativeColumns.length; i += 1) {
        const col = negativeColumns[i];
        if (useBlandRule) {
          if (col < pivotCol) pivotCol = col;
        } else {
          const cmp = estimates[col].compare(estimates[pivotCol]);
          if (cmp < 0 || (cmp === 0 && col < pivotCol)) pivotCol = col;
        }
      }

      let pivotRow = -1;
      let bestRatio = null;
      for (let r = 0; r < table.matrix.length; r += 1) {
        const elem = table.matrix[r][pivotCol];
        if (elem.sign <= 0) continue;
        const ratio = table.right[r].over(elem);
        if (pivotRow === -1) {
          pivotRow = r;
          bestRatio = ratio;
        } else {
          const cmp = ratio.compare(bestRatio);
          if (cmp < 0 || (cmp === 0 && table.basic[r] < table.basic[pivotRow])) {
            pivotRow = r;
            bestRatio = ratio;
          }
        }
      }

      if (pivotRow === -1) return 'unbounded';
      table.recalculateTableau(pivotRow, pivotCol);
    }

    return 'limit';
  }

  class PhaseOneTableau {
    constructor(matrix, right, prices, basic, artificial) {
      this.matrix = matrix;
      this.right = right;
      this.prices = prices;
      this.basic = basic;
      this.artificial = artificial;
      this.nonbasic = [];
      for (let col = 0; col < prices.length; col += 1) {
        if (!basic.includes(col)) {
          this.nonbasic.push(col);
        }
      }
    }

    getBasicPrices() {
      const result = [];
      for (let r = 0; r < this.basic.length; r += 1) {
        result.push(this.prices[this.basic[r]]);
      }
      return result;
    }

    calculateEstimates() {
      const basicPrices = this.getBasicPrices();
      const estimates = [];
      for (let col = 0; col < this.prices.length; col += 1) {
        let sum = zero;
        for (let r = 0; r < this.matrix.length; r += 1) {
          sum = sum.plus(basicPrices[r].times(this.matrix[r][col]));
        }
        estimates.push(sum.minus(this.prices[col]));
      }
      return estimates;
    }

    calculateObjective() {
      return dotProduct(this.getBasicPrices(), this.right);
    }

    recalculateTableau(pivotRow, pivotCol) {
      const pivot = this.matrix[pivotRow][pivotCol];
      if (!pivot.sign) throw new Error('Нулевой разрешающий элемент.');

      const colCount = this.matrix[pivotRow].length;
      const newPivotRow = [];
      for (let col = 0; col < colCount; col += 1) {
        newPivotRow.push(this.matrix[pivotRow][col].over(pivot));
      }
      const newPivotRight = this.right[pivotRow].over(pivot);

      for (let r = 0; r < this.matrix.length; r += 1) {
        if (r === pivotRow) continue;
        const factor = this.matrix[r][pivotCol];
        if (!factor.sign) continue;

        const updatedRow = [];
        for (let col = 0; col < colCount; col += 1) {
          updatedRow.push(this.matrix[r][col].minus(factor.times(newPivotRow[col])));
        }
        this.matrix[r] = updatedRow;
        this.right[r] = this.right[r].minus(factor.times(newPivotRight));
      }

      this.matrix[pivotRow] = newPivotRow;
      this.right[pivotRow] = newPivotRight;

      const freePos = this.nonbasic.indexOf(pivotCol);
      this.nonbasic[freePos] = this.basic[pivotRow];
      this.basic[pivotRow] = pivotCol;
    }

    extractPoint() {
      const point = [];
      for (let col = 0; col < this.prices.length; col += 1) {
        point.push(zero);
      }
      for (let r = 0; r < this.basic.length; r += 1) {
        point[this.basic[r]] = this.right[r];
      }
      return point;
    }
  }

  function buildPhaseOneTableau(subproblem) {
    const rowCount = subproblem.bounds.length;
    const originalWidth = subproblem.originalWidth;
    const prices = [];
    for (let col = 0; col < originalWidth; col += 1) {
      prices.push(zero);
    }

    const basic = [];
    const rowSigns = [];
    const matrix = [];
    const right = [];
    for (let r = 0; r < rowCount; r += 1) {
      basic.push(-1);
      const signFactor = subproblem.bounds[r].sign < 0 ? one.negate() : one;
      rowSigns.push(signFactor);

      const scaledRow = [];
      for (let col = 0; col < originalWidth; col += 1) {
        scaledRow.push(subproblem.constraints[r][col].times(signFactor));
      }
      matrix.push(scaledRow);
      right.push(subproblem.bounds[r].times(signFactor));
    }

    const artificial = new Set();

    function addColumn(targetRow, coeff, price) {
      const colIndex = prices.length;
      prices.push(price);
      for (let r = 0; r < rowCount; r += 1) {
        matrix[r].push(r === targetRow ? coeff : zero);
      }
      return colIndex;
    }

    for (let r = 0; r < rowCount; r += 1) {
      let sign = subproblem.relations[r];
      if (rowSigns[r].sign < 0) sign = FLIPPED_SIGN[sign];
      if (sign === '=') continue;

      const coeff = sign === '<=' ? one : one.negate();
      const col = addColumn(r, coeff, zero);
      if (sign === '<=') basic[r] = col;
    }

    for (let r = 0; r < rowCount; r += 1) {
      if (basic[r] !== -1) continue;

      for (let col = 0; col < originalWidth; col += 1) {
        const elem = matrix[r][col];
        let isUnit = elem.sign > 0;
        if (isUnit) {
          for (let other = 0; other < rowCount; other += 1) {
            if (other !== r && matrix[other][col].sign !== 0) {
              isUnit = false;
              break;
            }
          }
        }
        if (isUnit) {
          for (let c = 0; c < matrix[r].length; c += 1) {
            matrix[r][c] = matrix[r][c].over(elem);
          }
          right[r] = right[r].over(elem);
          basic[r] = col;
          break;
        }
      }

      if (basic[r] === -1) {
        const col = addColumn(r, one, one.negate());
        basic[r] = col;
        artificial.add(col);
      }
    }

    return new PhaseOneTableau(matrix, right, prices, basic, artificial);
  }

  function dotProduct(left, right) {
    let total = zero;
    for (let i = 0; i < left.length; i += 1) {
      total = total.plus(left[i].times(right[i]));
    }
    return total;
  }

  return { run };
})();
