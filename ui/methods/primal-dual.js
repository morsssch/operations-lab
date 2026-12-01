globalThis.labPrimalDual = (() => {
  const { zero, one } = labMath;
  const { parseProblem } = labProblem;
  const { linear, heading, formula, pairReport, linearResponse, canonicalForm, tableauSnapshot } = labReports;

  const MAX_STEPS = 300;
  const FLIPPED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

  function run(data) {
    const problem = parseProblem(data);
    const primal = solvePrimalProblem(problem);
    const pair = findDualSolutionTwoWays(problem, primal);

    const opening = [heading('Двойственная задача')];
    for (let i = 0; i < pair.model.statement.length; i += 1) {
      opening.push(formula(pair.model.statement[i]));
    }

    const closing = pair.viaMatrix
      ? [heading('Прямая и двойственная задачи'), ...pairReport(pair)]
      : [];

    return linearResponse(problem, primal, { opening, closing });
  }

  // одновременное нахождение двойственного плана двумя способами
  function findDualSolutionTwoWays(problem, primalResult) {
    const model = buildDualModel(problem);
    if (primalResult.status !== 'optimal') {
      return { model };
    }

    const table = primalResult.table;
    const originalVarCount = problem.objective.length;
    const rowCount = problem.bounds.length;

    // собираем столбцы всех переменных в исходной системе основные плюс балансовые
    const columns = collectAllColumns(problem, model, table);

    // возвращаем исходные знаки оценок и цен если исходная задача была на минимум
    const estimates = [];
    const prices = [];
    const rawEstimates = table.calculateEstimates();
    for (let col = 0; col < table.prices.length; col += 1) {
      if (problem.sense === 'max') {
        estimates.push(rawEstimates[col]);
        prices.push(table.prices[col]);
      } else {
        estimates.push(rawEstimates[col].negate());
        prices.push(table.prices[col].negate());
      }
    }

    // способ 2 находим y через обратную базисную матрицу cB умножить на B в минус первой
    const basicPrices = [];
    const basisNames = [];
    for (let r = 0; r < table.basic.length; r += 1) {
      const col = table.basic[r];
      basicPrices.push(prices[col]);
      basisNames.push(table.variableNames[col]);
    }

    const completeBasis = table.basic.length === rowCount;
    let basis = null;
    let inverted = null;
    if (completeBasis) {
      basis = buildBasisMatrix(columns, table.basic, rowCount);
      inverted = invertMatrix(basis);
    }

    const transformMatrix = inverted ?? table.rowTransform;
    const viaMatrix = multiplyVectorByMatrix(basicPrices, transformMatrix, rowCount);

    // способ 1 находим y из уравнений по итоговым оценкам дельта j
    const order = [];
    for (let col = originalVarCount; col < columns.length; col += 1) {
      order.push(col);
    }
    for (let col = 0; col < originalVarCount; col += 1) {
      order.push(col);
    }

    const equations = [];
    for (let i = 0; i < order.length; i += 1) {
      const col = order[i];
      const rightPart = prices[col].plus(estimates[col]);
      const eq = columns[col].slice();
      eq.push(rightPart);
      equations.push(eq);
    }

    const system = solveLinearSystem(equations, rowCount);
    if (!system.consistent) {
      throw new Error('Оценки итоговой таблицы противоречат друг другу.');
    }

    // если часть строк удалялась подставляем свободные компоненты из способа 2
    const viaEstimates = system.solution.slice();
    for (let col = 0; col < rowCount; col += 1) {
      if (!system.pivots.includes(col)) {
        viaEstimates[col] = viaMatrix[col];
      }
    }
    for (let i = 0; i < system.pivots.length; i += 1) {
      const pivotCol = system.pivots[i];
      const eq = system.matrix[i];
      let sumOthers = zero;
      for (let col = 0; col < rowCount; col += 1) {
        if (col !== pivotCol) {
          sumOthers = sumOthers.plus(eq[col].times(viaEstimates[col]));
        }
      }
      viaEstimates[pivotCol] = eq[rowCount].minus(sumOthers);
    }

    // проверяем совпадение двух способов и выполнение двойственных условий
    const verification = checkDualVector(problem, model, viaMatrix);
    const dualValue = dotProduct(problem.bounds, viaMatrix);
    let samePoint = true;
    for (let i = 0; i < rowCount; i += 1) {
      if (viaMatrix[i].compare(viaEstimates[i]) !== 0) {
        samePoint = false;
        break;
      }
    }
    const equalObjectives = primalResult.value.compare(dualValue) === 0;

    return {
      model,
      basis,
      inverted,
      basicPrices,
      viaMatrix,
      viaEstimates,
      system,
      prices,
      estimates,
      order,
      equations,
      names: table.variableNames,
      basisNames,
      primalValue: primalResult.value,
      dualValue,
      valid: samePoint && verification.valid && equalObjectives,
    };
  }

  function collectAllColumns(problem, model, table) {
    const originalVarCount = problem.objective.length;
    const rowCount = problem.bounds.length;
    const columns = [];

    for (let col = 0; col < table.variableNames.length; col += 1) {
      if (col < originalVarCount) {
        columns.push(model.columns[col]);
      } else {
        const name = table.variableNames[col];
        const constraintRow = table.slackRows.get(name);
        const coeff = problem.relations[constraintRow] === '<=' ? one : one.negate();
        const slackCol = [];
        for (let r = 0; r < rowCount; r += 1) {
          slackCol.push(r === constraintRow ? coeff : zero);
        }
        columns.push(slackCol);
      }
    }
    return columns;
  }

  function buildBasisMatrix(columns, basic, rowCount) {
    const basis = [];
    for (let r = 0; r < rowCount; r += 1) {
      const row = [];
      for (let j = 0; j < basic.length; j += 1) {
        row.push(columns[basic[j]][r]);
      }
      basis.push(row);
    }
    return basis;
  }

  function multiplyVectorByMatrix(vector, matrix, colCount) {
    const result = [];
    for (let col = 0; col < colCount; col += 1) {
      let sum = zero;
      for (let r = 0; r < vector.length; r += 1) {
        sum = sum.plus(vector[r].times(matrix[r][col]));
      }
      result.push(sum);
    }
    return result;
  }

  // обращение квадратной матрицы методом гаусса жордана
  function invertMatrix(matrix) {
    const size = matrix.length;
    const augmented = [];
    for (let r = 0; r < size; r += 1) {
      const row = matrix[r].slice();
      for (let c = 0; c < size; c += 1) {
        row.push(r === c ? one : zero);
      }
      augmented.push(row);
    }

    const reduced = reduceMatrix(augmented, size);
    if (reduced.pivots.length !== size) {
      throw new Error('Базисная матрица вырождена.');
    }

    const inverted = [];
    for (let r = 0; r < size; r += 1) {
      inverted.push(reduced.matrix[r].slice(size));
    }
    return inverted;
  }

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
      inequalities.push(`${linear(columns[j], names)} ${relation} ${problem.objective[j]}`);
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
    let valid = true;
    const constraints = [];
    for (let j = 0; j < model.columns.length; j += 1) {
      const left = dotProduct(model.columns[j], point);
      const right = problem.objective[j];
      const ok = checkRelation(left, model.relation, right);
      if (!ok) valid = false;
      constraints.push({ left, right, relation: model.relation, valid: ok });
    }

    const signs = [];
    for (let i = 0; i < point.length; i += 1) {
      const relation = model.domains[i];
      const ok = relation === null || checkRelation(point[i], relation, zero);
      if (!ok) valid = false;
      signs.push({ value: point[i], relation, valid: ok });
    }

    return { constraints, signs, valid };
  }

  function checkRelation(left, relation, right) {
    const cmp = left.compare(right);
    if (relation === '=') return cmp === 0;
    if (relation === '<=') return cmp <= 0;
    return cmp >= 0;
  }

  function reduceMatrix(rows, varCount) {
    const matrix = [];
    for (let r = 0; r < rows.length; r += 1) {
      matrix.push(rows[r].slice());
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

    return { matrix, pivots };
  }

  function solveLinearSystem(rows, varCount) {
    const { matrix, pivots } = reduceMatrix(rows, varCount);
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

  // выбор подходящего метода для решения прямой задачи
  function solvePrimalProblem(problem) {
    let table = buildInitialTableau(problem, false);
    let status;
    const route = [];

    if (table && allNonNegative(table.right)) {
      route.push('Прямой симплекс');
      status = runPrimalSimplex(table);
    } else if (table && allNonNegative(table.calculateEstimates())) {
      route.push('Двойственный симплекс');
      status = runDualSimplex(table);
    } else {
      route.push('МИБ (фаза I → фаза II)');
      const mib = solveByArtificialBasis(problem);
      table = mib.table;
      status = mib.status;
    }

    return buildResult(problem, table, status, route);
  }

  function runPrimalSimplex(
    table,
    title = 'Начальная таблица',
    finalNote = 'Все Δ ≥ 0 и δ ≥ 0: решение найдено.',
  ) {
    if (!allNonNegative(table.right)) {
      throw new Error('Для прямого симплекса нужен допустимый начальный план.');
    }

    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const estimates = table.calculateEstimates();
      const negativeCols = [];
      for (let i = 0; i < table.nonbasic.length; i += 1) {
        const col = table.nonbasic[i];
        if (!table.artificial.has(col) && estimates[col].sign < 0) {
          negativeCols.push(col);
        }
      }

      if (negativeCols.length === 0) {
        table.record(title, finalNote);
        return 'optimal';
      }
      if (step === MAX_STEPS) break;

      const basisKey = getBasisKey(table.basic);
      if (!useBlandRule && visitedBases.has(basisKey)) {
        useBlandRule = true;
        table.note('Переход к правилу Бланда', 'Базис повторился. Дальше выбираем по индексам.');
      }
      visitedBases.add(basisKey);

      let pivotCol = negativeCols[0];
      for (let i = 1; i < negativeCols.length; i += 1) {
        const col = negativeCols[i];
        if (useBlandRule) {
          if (col < pivotCol) pivotCol = col;
        } else {
          const cmp = estimates[col].compare(estimates[pivotCol]);
          if (cmp < 0 || (cmp === 0 && col < pivotCol)) pivotCol = col;
        }
      }

      const pivotColName = table.variableNames[pivotCol];
      const ratios = [];
      let pivotRow = -1;
      for (let r = 0; r < table.matrix.length; r += 1) {
        const elem = table.matrix[r][pivotCol];
        if (elem.sign > 0) {
          const ratio = table.right[r].over(elem);
          ratios.push(ratio);
          if (pivotRow === -1) {
            pivotRow = r;
          } else {
            const cmp = ratio.compare(ratios[pivotRow]);
            if (cmp < 0 || (cmp === 0 && table.basic[r] < table.basic[pivotRow])) {
              pivotRow = r;
            }
          }
        } else {
          ratios.push(null);
        }
      }

      if (pivotRow === -1) {
        const text = `В столбце ${pivotColName} нет положительных элементов: целевая функция не ограничена.`;
        table.record(title, text, { columnRatios: ratios });
        return 'unbounded';
      }

      const pivotRowName = table.variableNames[table.basic[pivotRow]];
      const pivotElement = table.matrix[pivotRow][pivotCol];
      const reason = useBlandRule ? 'правило Бланда' : `наименьшая Δ = ${estimates[pivotCol]}`;
      const explanation =
        `Ведущий столбец ${pivotColName} (${reason}). ` +
        `Ведущая строка ${pivotRowName} (min δ/a = ${ratios[pivotRow]}). ` +
        `Ведущий элемент ${pivotElement}.`;

      table.record(title, explanation, {
        columnRatios: ratios,
        pivot: [pivotRow, pivotCol],
      });
      table.recalculateTableau(pivotRow, pivotCol);
      title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
    }

    table.record(title, 'Достигнут предел пересчётов.');
    return 'limit';
  }

  function runDualSimplex(table, title = 'Начальная таблица') {
    if (!allNonNegative(table.calculateEstimates())) {
      throw new Error('Для двойственного симплекса необходимы Δj ≥ 0.');
    }

    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const negativeRows = [];
      for (let r = 0; r < table.right.length; r += 1) {
        if (table.right[r].sign < 0) negativeRows.push(r);
      }

      if (negativeRows.length === 0) {
        table.record(title, 'Все δ ≥ 0 и Δ ≥ 0: решение найдено.');
        return 'optimal';
      }
      if (step === MAX_STEPS) break;

      const basisKey = getBasisKey(table.basic);
      if (!useBlandRule && visitedBases.has(basisKey)) {
        useBlandRule = true;
        table.note('Переход к правилу Бланда', 'Базис повторился. Дальше выбираем по индексам.');
      }
      visitedBases.add(basisKey);

      let pivotRow = negativeRows[0];
      for (let i = 1; i < negativeRows.length; i += 1) {
        const r = negativeRows[i];
        if (useBlandRule) {
          if (table.basic[r] < table.basic[pivotRow]) pivotRow = r;
        } else {
          const cmp = table.right[r].compare(table.right[pivotRow]);
          if (cmp < 0 || (cmp === 0 && table.basic[r] < table.basic[pivotRow])) pivotRow = r;
        }
      }

      const pivotRowName = table.variableNames[table.basic[pivotRow]];
      const estimates = table.calculateEstimates();
      const ratios = new Map();
      for (let i = 0; i < table.nonbasic.length; i += 1) {
        const col = table.nonbasic[i];
        const elem = table.matrix[pivotRow][col];
        if (elem.sign < 0) {
          ratios.set(col, estimates[col].over(elem));
        }
      }

      if (ratios.size === 0) {
        const text = `В строке ${pivotRowName} (δ < 0) нет отрицательных элементов: ограничения несовместны.`;
        table.record(title, text, { rowRatios: ratios });
        return 'infeasible';
      }

      let pivotCol = -1;
      let bestRatio = null;
      for (const [col, ratio] of ratios) {
        if (pivotCol === -1) {
          pivotCol = col;
          bestRatio = ratio;
        } else {
          const cmp = ratio.compare(bestRatio);
          if (cmp > 0 || (cmp === 0 && col < pivotCol)) {
            pivotCol = col;
            bestRatio = ratio;
          }
        }
      }

      const pivotColName = table.variableNames[pivotCol];
      const pivotElement = table.matrix[pivotRow][pivotCol];
      const reason = useBlandRule ? 'правило Бланда' : `наименьшая δ = ${table.right[pivotRow]}`;
      const explanation =
        `Ведущая строка ${pivotRowName} (${reason}). ` +
        `Ведущий столбец ${pivotColName} (max Δ/a = ${ratios.get(pivotCol)}). ` +
        `Ведущий элемент ${pivotElement}.`;

      table.record(title, explanation, {
        rowRatios: ratios,
        pivot: [pivotRow, pivotCol],
      });
      table.recalculateTableau(pivotRow, pivotCol);
      title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
    }

    table.record(title, 'Достигнут предел пересчётов.');
    return 'limit';
  }

  function solveByArtificialBasis(problem) {
    const table = buildInitialTableau(problem, true);
    const originalPrices = table.prices.slice();

    if (table.artificial.size === 0) {
      const status = runPrimalSimplex(table, 'Искусственные переменные не нужны. Начальная таблица');
      return { table, status };
    }

    const phaseOnePrices = [];
    for (let col = 0; col < table.prices.length; col += 1) {
      phaseOnePrices.push(table.artificial.has(col) ? one.negate() : zero);
    }
    table.prices = phaseOnePrices;

    const phaseOneStatus = runPrimalSimplex(
      table,
      'Фаза I: f(x, w) → max',
      'Все Δ ≥ 0 и δ ≥ 0: фаза I завершена.',
    );
    if (phaseOneStatus !== 'optimal') {
      return { table, status: 'limit' };
    }

    const phaseOneValue = table.calculateObjective();
    if (phaseOneValue.sign !== 0) {
      table.note('Фаза I завершена', `f(x, w) = ${phaseOneValue} < 0: допустимого плана нет.`);
      return { table, status: 'infeasible' };
    }

    let row = 0;
    while (row < table.basic.length) {
      const basicCol = table.basic[row];
      if (table.artificial.has(basicCol)) {
        let enteringCol = -1;
        for (let i = 0; i < table.nonbasic.length; i += 1) {
          const col = table.nonbasic[i];
          if (!table.artificial.has(col) && table.matrix[row][col].sign !== 0) {
            if (enteringCol === -1 || col < enteringCol) enteringCol = col;
          }
        }

        if (enteringCol === -1) {
          const originalRowNumber = table.originalRows[row] + 1;
          table.note(
            `Удаляем зависимое ограничение №${originalRowNumber}`,
            'Строка нулевая по настоящим переменным.',
          );
          table.dropRow(row);
          continue;
        }

        const leavingName = table.variableNames[basicCol];
        const enteringName = table.variableNames[enteringCol];
        table.recalculateTableau(row, enteringCol);
        table.record(
          `Убираем ${leavingName} из базиса`,
          `${leavingName} заменяется на ${enteringName}.`,
        );
      }
      row += 1;
    }

    table.switchToPhaseTwo(originalPrices);
    const status = runPrimalSimplex(table, 'Фаза II: таблица без W, Δ по исходной целевой функции');
    return { table, status };
  }

  class PairTableau {
    constructor(matrix, right, prices, variableNames, basic, rowSigns, artificial, slackRows, constant) {
      this.matrix = matrix;
      this.right = right;
      this.prices = prices;
      this.variableNames = variableNames;
      this.basic = basic;
      this.artificial = artificial;
      this.slackRows = slackRows;
      this.constant = constant;
      this.nonbasic = [];
      this.originalRows = [];
      this.rowTransform = [];
      this.redundant = [];

      for (let col = 0; col < prices.length; col += 1) {
        if (!basic.includes(col)) this.nonbasic.push(col);
      }
      for (let r = 0; r < right.length; r += 1) {
        this.originalRows.push(r);
        const transformRow = [];
        for (let c = 0; c < right.length; c += 1) {
          transformRow.push(r === c ? rowSigns[r] : zero);
        }
        this.rowTransform.push(transformRow);
      }

      this.steps = [];
      this.canonical = canonicalForm(this);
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
      return dotProduct(this.getBasicPrices(), this.right).plus(this.constant);
    }

    note(title, explanation) {
      this.steps.push({ title, explanation });
    }

    record(title, explanation, options = {}) {
      const estimates = this.calculateEstimates();
      const value = this.calculateObjective();
      this.steps.push(tableauSnapshot(this, title, explanation, estimates, value, options));
    }

    recalculateTableau(pivotRow, pivotCol) {
      const pivot = this.matrix[pivotRow][pivotCol];
      if (!pivot.sign) throw new Error('Нулевой разрешающий элемент.');

      const colCount = this.matrix[pivotRow].length;
      const origRowCount = this.rowTransform[pivotRow].length;

      const newPivotRow = [];
      for (let col = 0; col < colCount; col += 1) {
        newPivotRow.push(this.matrix[pivotRow][col].over(pivot));
      }
      const newPivotRight = this.right[pivotRow].over(pivot);
      const newPivotTransform = [];
      for (let c = 0; c < origRowCount; c += 1) {
        newPivotTransform.push(this.rowTransform[pivotRow][c].over(pivot));
      }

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

        const updatedTransform = [];
        for (let c = 0; c < origRowCount; c += 1) {
          updatedTransform.push(this.rowTransform[r][c].minus(factor.times(newPivotTransform[c])));
        }
        this.rowTransform[r] = updatedTransform;
      }

      this.matrix[pivotRow] = newPivotRow;
      this.right[pivotRow] = newPivotRight;
      this.rowTransform[pivotRow] = newPivotTransform;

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

    dropRow(rowIndex) {
      this.matrix.splice(rowIndex, 1);
      this.right.splice(rowIndex, 1);
      this.basic.splice(rowIndex, 1);
      this.originalRows.splice(rowIndex, 1);
      this.redundant.push(this.rowTransform.splice(rowIndex, 1)[0]);
    }

    switchToPhaseTwo(originalPrices) {
      const keptCols = [];
      const newIndexByOld = new Map();
      for (let col = 0; col < this.prices.length; col += 1) {
        if (!this.artificial.has(col)) {
          newIndexByOld.set(col, keptCols.length);
          keptCols.push(col);
        }
      }

      const newMatrix = [];
      for (let r = 0; r < this.matrix.length; r += 1) {
        const newRow = [];
        for (let i = 0; i < keptCols.length; i += 1) {
          newRow.push(this.matrix[r][keptCols[i]]);
        }
        newMatrix.push(newRow);
      }
      this.matrix = newMatrix;

      const newPrices = [];
      const newNames = [];
      for (let i = 0; i < keptCols.length; i += 1) {
        const oldCol = keptCols[i];
        newPrices.push(originalPrices[oldCol]);
        newNames.push(this.variableNames[oldCol]);
      }
      this.prices = newPrices;
      this.variableNames = newNames;

      const newBasic = [];
      for (let r = 0; r < this.basic.length; r += 1) {
        newBasic.push(newIndexByOld.get(this.basic[r]));
      }
      this.basic = newBasic;

      const newNonbasic = [];
      for (let i = 0; i < this.nonbasic.length; i += 1) {
        const oldCol = this.nonbasic[i];
        if (newIndexByOld.has(oldCol)) newNonbasic.push(newIndexByOld.get(oldCol));
      }
      this.nonbasic = newNonbasic;
      this.artificial.clear();
    }
  }

  function buildInitialTableau(problem, feasibleStart) {
    const rowCount = problem.bounds.length;
    const originalVarCount = problem.objective.length;

    const variableNames = [];
    const prices = [];
    for (let col = 0; col < originalVarCount; col += 1) {
      variableNames.push(`x${col + 1}`);
      prices.push(problem.sense === 'max' ? problem.objective[col] : problem.objective[col].negate());
    }

    const basic = [];
    const rowSigns = [];
    const matrix = [];
    const right = [];

    for (let r = 0; r < rowCount; r += 1) {
      basic.push(-1);
      const signFactor = chooseRowSign(problem, r, originalVarCount, feasibleStart);
      rowSigns.push(signFactor);

      const scaledRow = [];
      for (let col = 0; col < originalVarCount; col += 1) {
        scaledRow.push(problem.constraints[r][col].times(signFactor));
      }
      matrix.push(scaledRow);
      right.push(problem.bounds[r].times(signFactor));
    }

    const artificial = new Set();
    const slackRows = new Map();

    function addColumn(name, targetRow, coeff) {
      const colIndex = variableNames.length;
      variableNames.push(name);
      prices.push(zero);
      for (let r = 0; r < rowCount; r += 1) {
        matrix[r].push(r === targetRow ? coeff : zero);
      }
      return colIndex;
    }

    for (let r = 0; r < rowCount; r += 1) {
      let sign = problem.relations[r];
      if (rowSigns[r].sign < 0) sign = FLIPPED_SIGN[sign];
      if (sign === '=') continue;

      const name = `x${variableNames.length + 1}`;
      const coeff = sign === '<=' ? one : one.negate();
      const col = addColumn(name, r, coeff);
      slackRows.set(name, r);
      if (sign === '<=') basic[r] = col;
    }

    for (let r = 0; r < rowCount; r += 1) {
      if (basic[r] !== -1) continue;

      for (let col = 0; col < originalVarCount; col += 1) {
        const elem = matrix[r][col];
        if (elem.sign > 0 && isUnitColumn(matrix, r, col)) {
          for (let c = 0; c < matrix[r].length; c += 1) {
            matrix[r][c] = matrix[r][c].over(elem);
          }
          right[r] = right[r].over(elem);
          rowSigns[r] = rowSigns[r].over(elem);
          basic[r] = col;
          break;
        }
      }

      if (basic[r] !== -1) continue;
      if (!feasibleStart) return null;

      const col = addColumn(`W${artificial.size + 1}`, r, one);
      basic[r] = col;
      artificial.add(col);
    }

    return new PairTableau(
      matrix,
      right,
      prices,
      variableNames,
      basic,
      rowSigns,
      artificial,
      slackRows,
      problem.constant ?? zero,
    );
  }

  function chooseRowSign(problem, row, originalVarCount, feasibleStart) {
    if (feasibleStart) {
      return problem.bounds[row].sign < 0 ? one.negate() : one;
    }
    const relation = problem.relations[row];
    if (relation === '>=') return one.negate();
    if (relation !== '=') return one;

    for (let col = 0; col < originalVarCount; col += 1) {
      const elem = problem.constraints[row][col];
      if (elem.sign !== 0 && isUnitColumn(problem.constraints, row, col)) {
        return elem.sign > 0 ? one : one.negate();
      }
    }
    return one;
  }

  function isUnitColumn(matrix, targetRow, col) {
    for (let r = 0; r < matrix.length; r += 1) {
      if (r !== targetRow && matrix[r][col].sign !== 0) return false;
    }
    return true;
  }

  function allNonNegative(values) {
    for (let i = 0; i < values.length; i += 1) {
      if (values[i].sign < 0) return false;
    }
    return true;
  }

  function getBasisKey(basic) {
    const copy = basic.slice().sort((a, b) => a - b);
    return copy.join(',');
  }

  function buildResult(problem, table, status, route) {
    if (status !== 'optimal') {
      return { table, status, route, point: [], value: null };
    }
    const point = table.extractPoint().slice(0, problem.objective.length);
    const value = dotProduct(problem.objective, point);
    return { table, status, route, point, value };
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
