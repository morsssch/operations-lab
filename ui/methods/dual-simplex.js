globalThis.labDualSimplex = (() => {
  const { zero, one } = labMath;
  const { parseProblem } = labProblem;
  const { heading, prose, formula, linearResponse, canonicalForm, tableauSnapshot } = labReports;

  const MAX_STEPS = 300;
  const FLIPPED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

  function run(data) {
    const problem = parseProblem(data);
    const result = solveDualTask(problem);
    const opening = [];
    const beforePlan = [];

    if (result.substitutions) {
      opening.push(
        heading('Замена ограниченных переменных'),
        prose('Верхние границы следуют из исходных ограничений и неотрицательности переменных.'),
      );
      for (let i = 0; i < result.substitutions.length; i += 1) {
        opening.push(formula(result.substitutions[i]));
      }
      beforePlan.push(prose('Возвращаемся к исходным переменным по формулам замены.'));
    }

    return linearResponse(problem, result, { opening, beforePlan });
  }

  // выбор маршрута решения для вкладки двойственного симплекс метода
  function solveDualTask(problem) {
    const initial = buildInitialTableau(problem, false);
    if (!initial) {
      const mib = solveByArtificialBasis(problem);
      return buildResult(problem, mib.table, mib.status, [
        'Двойственный симплекс неприменим: нет начального базиса',
        'МИБ (фаза I → фаза II)',
      ]);
    }

    const isPrimalFeasible = allNonNegative(initial.right);
    const isDualFeasible = allNonNegative(initial.calculateEstimates());

    // если все оценки уже неотрицательны сразу запускаем двойственный симплекс
    if (isDualFeasible) {
      const label = isPrimalFeasible ? 'Двойственный симплекс (уже оптимально)' : 'Двойственный симплекс';
      const status = runDualSimplex(initial);
      return buildResult(problem, initial, status, [label]);
    }

    // если есть отрицательные оценки пробуем замену ограниченных переменных
    const transformed = tryBoundedSubstitution(problem, initial);
    if (transformed) {
      const status = runDualSimplex(transformed.table, 'Начальная таблица после замены');
      initial.record('Начальная таблица до замены', 'Есть отрицательные оценки Δ.');
      transformed.table.steps.unshift(...initial.steps);

      const result = buildResult(
        problem,
        transformed.table,
        status,
        ['Замена ограниченных переменных → двойственный симплекс'],
        transformed.restore,
      );
      return { ...result, substitutions: transformed.substitutions };
    }

    if (isPrimalFeasible) {
      const status = runPrimalSimplex(initial);
      return buildResult(problem, initial, status, [
        'Двойственный симплекс неприменим: Δj < 0 → прямой симплекс',
      ]);
    }

    const mib = solveByArtificialBasis(problem);
    return buildResult(problem, mib.table, mib.status, [
      'Двойственный симплекс неприменим: есть Δj < 0',
      'МИБ (фаза I → фаза II)',
    ]);
  }

  // основной цикл двойственного симплекс метода
  function runDualSimplex(table, title = 'Начальная таблица') {
    if (!allNonNegative(table.calculateEstimates())) {
      throw new Error('Для двойственного симплекса необходимы Δj ≥ 0.');
    }

    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      // ищем строки с отрицательной правой частью
      const negativeRows = findNegativeRightRows(table);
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

      // выбираем ведущую строку с наименьшей отрицательной правой частью
      const pivotRow = chooseDualPivotRow(table, negativeRows, useBlandRule);
      const pivotRowName = table.variableNames[table.basic[pivotRow]];

      // считаем отношения дельта к отрицательным элементам ведущей строки
      const estimates = table.calculateEstimates();
      const ratios = calculateDualRowRatios(table, pivotRow, estimates);

      // если в ведущей строке нет отрицательных элементов задача несовместна
      if (ratios.size === 0) {
        const text = `В строке ${pivotRowName} (δ < 0) нет отрицательных элементов: ограничения несовместны.`;
        table.record(title, text, { rowRatios: ratios });
        return 'infeasible';
      }

      // выбираем ведущий столбец с максимальным отношением дельта к элементу
      const pivotCol = chooseDualPivotColumn(ratios);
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

  function findNegativeRightRows(table) {
    const result = [];
    for (let row = 0; row < table.right.length; row += 1) {
      if (table.right[row].sign < 0) {
        result.push(row);
      }
    }
    return result;
  }

  function chooseDualPivotRow(table, candidates, useBlandRule) {
    let bestRow = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      const row = candidates[i];
      if (useBlandRule) {
        if (table.basic[row] < table.basic[bestRow]) {
          bestRow = row;
        }
      } else {
        const cmp = table.right[row].compare(table.right[bestRow]);
        if (cmp < 0 || (cmp === 0 && table.basic[row] < table.basic[bestRow])) {
          bestRow = row;
        }
      }
    }
    return bestRow;
  }

  function calculateDualRowRatios(table, pivotRow, estimates) {
    const ratios = new Map();
    for (let i = 0; i < table.nonbasic.length; i += 1) {
      const col = table.nonbasic[i];
      const elem = table.matrix[pivotRow][col];
      if (elem.sign < 0) {
        ratios.set(col, estimates[col].over(elem));
      }
    }
    return ratios;
  }

  function chooseDualPivotColumn(ratios) {
    let bestCol = -1;
    let bestRatio = null;
    for (const [col, ratio] of ratios) {
      if (bestCol === -1) {
        bestCol = col;
        bestRatio = ratio;
        continue;
      }
      const cmp = ratio.compare(bestRatio);
      if (cmp > 0 || (cmp === 0 && col < bestCol)) {
        bestCol = col;
        bestRatio = ratio;
      }
    }
    return bestCol;
  }

  // поиск верхней границы переменной по исходным ограничениям
  function findVariableUpperBound(problem, col) {
    let bestBound = null;

    for (let r = 0; r < problem.constraints.length; r += 1) {
      const row = problem.constraints[r];
      const coeff = row[col];
      const rightPart = problem.bounds[r];

      if (problem.relations[r] === '>=' || rightPart.sign < 0 || coeff.sign <= 0) {
        continue;
      }

      let hasNegative = false;
      for (let c = 0; c < row.length; c += 1) {
        if (row[c].sign < 0) {
          hasNegative = true;
          break;
        }
      }
      if (hasNegative) continue;

      const candidate = rightPart.over(coeff);
      if (bestBound === null || candidate.compare(bestBound) < 0) {
        bestBound = candidate;
      }
    }

    return bestBound;
  }

  // замена ограниченных переменных с отрицательными оценками
  function tryBoundedSubstitution(problem, initial) {
    const estimates = initial.calculateEstimates();
    const replacedCols = [];

    for (let i = 0; i < initial.nonbasic.length; i += 1) {
      const col = initial.nonbasic[i];
      if (estimates[col].sign < 0) {
        if (col >= problem.objective.length) {
          return null;
        }
        replacedCols.push(col);
      }
    }

    const upperBounds = new Map();
    for (let i = 0; i < replacedCols.length; i += 1) {
      const col = replacedCols[i];
      const bound = findVariableUpperBound(problem, col);
      if (bound === null) return null;
      upperBounds.set(col, bound);
    }

    const varCount = problem.objective.length;
    const variableNames = [];
    const offsets = [];
    const newObjective = [];

    for (let col = 0; col < varCount; col += 1) {
      if (upperBounds.has(col)) {
        variableNames.push(`x${col + 1}′`);
        offsets.push(upperBounds.get(col));
        newObjective.push(problem.objective[col].negate());
      } else {
        variableNames.push(`x${col + 1}`);
        offsets.push(zero);
        newObjective.push(problem.objective[col]);
      }
    }

    const newConstraints = [];
    const newRight = [];
    const newRelations = problem.relations.slice();

    for (let r = 0; r < problem.constraints.length; r += 1) {
      const row = [];
      for (let col = 0; col < varCount; col += 1) {
        const val = problem.constraints[r][col];
        row.push(upperBounds.has(col) ? val.negate() : val);
      }
      newConstraints.push(row);

      const shift = dotProduct(problem.constraints[r], offsets);
      newRight.push(problem.bounds[r].minus(shift));
    }

    // добавляем ограничения на новые переменные не больше верхней границы
    for (const [col, bound] of upperBounds) {
      const boundRow = [];
      for (let j = 0; j < varCount; j += 1) {
        boundRow.push(j === col ? one : zero);
      }
      newConstraints.push(boundRow);
      newRight.push(bound);
      newRelations.push('<=');
    }

    const objectiveShift = dotProduct(problem.objective, offsets);
    const constant = problem.sense === 'max' ? objectiveShift : objectiveShift.negate();

    const table = buildInitialTableau({
      objective: newObjective,
      constraints: newConstraints,
      bounds: newRight,
      relations: newRelations,
      sense: problem.sense,
      variableNames,
      constant,
    }, false);

    if (!table || !allNonNegative(table.calculateEstimates())) {
      return null;
    }

    const substitutions = [];
    for (const [col, bound] of upperBounds) {
      const name = variableNames[col];
      substitutions.push(`x${col + 1} = ${bound} − ${name}, 0 ≤ ${name} ≤ ${bound}`);
    }

    function restore(point) {
      const original = [];
      for (let col = 0; col < point.length; col += 1) {
        if (upperBounds.has(col)) {
          original.push(upperBounds.get(col).minus(point[col]));
        } else {
          original.push(point[col]);
        }
      }
      return original;
    }

    return { table, substitutions, restore };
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

  class DualTableau {
    constructor(matrix, right, prices, variableNames, basic, artificial, constant) {
      this.matrix = matrix;
      this.right = right;
      this.prices = prices;
      this.variableNames = variableNames;
      this.basic = basic;
      this.artificial = artificial;
      this.constant = constant;
      this.nonbasic = [];
      this.originalRows = [];

      for (let col = 0; col < prices.length; col += 1) {
        if (!basic.includes(col)) this.nonbasic.push(col);
      }
      for (let r = 0; r < right.length; r += 1) {
        this.originalRows.push(r);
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

    dropRow(rowIndex) {
      this.matrix.splice(rowIndex, 1);
      this.right.splice(rowIndex, 1);
      this.basic.splice(rowIndex, 1);
      this.originalRows.splice(rowIndex, 1);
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

    const variableNames = problem.variableNames
      ? problem.variableNames.slice()
      : [];
    if (variableNames.length === 0) {
      for (let col = 0; col < originalVarCount; col += 1) {
        variableNames.push(`x${col + 1}`);
      }
    }

    const prices = [];
    for (let col = 0; col < originalVarCount; col += 1) {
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

      const coeff = sign === '<=' ? one : one.negate();
      const col = addColumn(`x${variableNames.length + 1}`, r, coeff);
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

    return new DualTableau(
      matrix,
      right,
      prices,
      variableNames,
      basic,
      artificial,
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

  function buildResult(problem, table, status, route, restore) {
    let point = [];
    let value = null;
    if (status === 'optimal') {
      point = table.extractPoint().slice(0, problem.objective.length);
      if (restore) {
        point = restore(point);
      }
      value = dotProduct(problem.objective, point);
    }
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
