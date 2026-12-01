globalThis.labArtificialBasis = (() => {
  const { zero, one } = labMath;
  const { parseProblem } = labProblem;
  const { linearResponse, canonicalForm, tableauSnapshot } = labReports;

  const MAX_STEPS = 300;
  const FLIPPED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

  function run(data) {
    const problem = parseProblem(data);
    const result = solveByArtificialBasis(problem);
    return linearResponse(problem, result);
  }

  // метод искусственного базиса фаза 1 и фаза 2
  function solveByArtificialBasis(problem) {
    const table = buildInitialTableau(problem);
    const originalPrices = table.prices.slice();

    if (table.artificial.size === 0) {
      const status = runPrimalSimplex(table, 'Искусственные переменные не нужны. Начальная таблица');
      return buildResult(problem, table, status, ['МИБ (фаза I → фаза II)']);
    }

    // фаза 1 задаем вспомогательную целевую функцию минус сумма всех W
    const phaseOnePrices = [];
    for (let col = 0; col < table.prices.length; col += 1) {
      if (table.artificial.has(col)) {
        phaseOnePrices.push(one.negate());
      } else {
        phaseOnePrices.push(zero);
      }
    }
    table.prices = phaseOnePrices;

    const phaseOneStatus = runPrimalSimplex(
      table,
      'Фаза I: f(x, w) → max',
      'Все Δ ≥ 0 и δ ≥ 0: фаза I завершена.',
    );
    if (phaseOneStatus !== 'optimal') {
      return buildResult(problem, table, 'limit', ['МИБ (фаза I → фаза II)']);
    }

    // если максимум вспомогательной функции не равен нулю допустимых планов нет
    const phaseOneValue = table.calculateObjective();
    if (phaseOneValue.sign !== 0) {
      table.note('Фаза I завершена', `f(x, w) = ${phaseOneValue} < 0: допустимого плана нет.`);
      return buildResult(problem, table, 'infeasible', ['МИБ (фаза I → фаза II)']);
    }

    // убираем оставшиеся нулевые искусственные переменные из базиса
    removeArtificialFromBasis(table);

    // фаза 2 удаляем столбцы W возвращаем исходные цены и дорешиваем симплексом
    table.switchToPhaseTwo(originalPrices);
    const phaseTwoStatus = runPrimalSimplex(
      table,
      'Фаза II: таблица без W, Δ по исходной целевой функции',
    );
    return buildResult(problem, table, phaseTwoStatus, ['МИБ (фаза I → фаза II)']);
  }

  function removeArtificialFromBasis(table) {
    let row = 0;
    while (row < table.basic.length) {
      const basicCol = table.basic[row];
      if (!table.artificial.has(basicCol)) {
        row += 1;
        continue;
      }

      // ищем любую настоящую переменную с ненулевым коэффициентом в этой строке
      let enteringCol = -1;
      for (let i = 0; i < table.nonbasic.length; i += 1) {
        const col = table.nonbasic[i];
        if (!table.artificial.has(col) && table.matrix[row][col].sign !== 0) {
          if (enteringCol === -1 || col < enteringCol) {
            enteringCol = col;
          }
        }
      }

      // если вся строка по настоящим переменным нулевая значит ограничение зависимое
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
      row += 1;
    }
  }

  function runPrimalSimplex(
    table,
    title = 'Начальная таблица',
    finalNote = 'Все Δ ≥ 0 и δ ≥ 0: решение найдено.',
  ) {
    for (let row = 0; row < table.right.length; row += 1) {
      if (table.right[row].sign < 0) {
        throw new Error('Для прямого симплекса нужен допустимый начальный план.');
      }
    }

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

      if (negativeColumns.length === 0) {
        table.record(title, finalNote);
        return 'optimal';
      }
      if (step === MAX_STEPS) {
        break;
      }

      const basisKey = getBasisKey(table.basic);
      if (!useBlandRule && visitedBases.has(basisKey)) {
        useBlandRule = true;
        table.note('Переход к правилу Бланда', 'Базис повторился. Дальше выбираем по индексам.');
      }
      visitedBases.add(basisKey);

      const pivotCol = choosePivotColumn(negativeColumns, estimates, useBlandRule);
      const pivotColName = table.variableNames[pivotCol];
      const ratios = calculateColumnRatios(table, pivotCol);
      const pivotRow = choosePivotRow(table, ratios);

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

  function choosePivotColumn(candidates, estimates, useBlandRule) {
    let bestCol = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      const col = candidates[i];
      if (useBlandRule) {
        if (col < bestCol) bestCol = col;
      } else {
        const cmp = estimates[col].compare(estimates[bestCol]);
        if (cmp < 0 || (cmp === 0 && col < bestCol)) {
          bestCol = col;
        }
      }
    }
    return bestCol;
  }

  function calculateColumnRatios(table, pivotCol) {
    const ratios = [];
    for (let row = 0; row < table.matrix.length; row += 1) {
      const elem = table.matrix[row][pivotCol];
      if (elem.sign > 0) {
        ratios.push(table.right[row].over(elem));
      } else {
        ratios.push(null);
      }
    }
    return ratios;
  }

  function choosePivotRow(table, ratios) {
    let bestRow = -1;
    for (let row = 0; row < ratios.length; row += 1) {
      if (ratios[row] === null) continue;
      if (bestRow === -1) {
        bestRow = row;
        continue;
      }
      const cmp = ratios[row].compare(ratios[bestRow]);
      if (cmp < 0 || (cmp === 0 && table.basic[row] < table.basic[bestRow])) {
        bestRow = row;
      }
    }
    return bestRow;
  }

  function getBasisKey(basic) {
    const copy = basic.slice();
    copy.sort((a, b) => a - b);
    return copy.join(',');
  }

  class ArtificialTableau {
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
        if (!basic.includes(col)) {
          this.nonbasic.push(col);
        }
      }
      for (let row = 0; row < right.length; row += 1) {
        this.originalRows.push(row);
      }

      this.steps = [];
      this.canonical = canonicalForm(this);
    }

    getBasicPrices() {
      const result = [];
      for (let row = 0; row < this.basic.length; row += 1) {
        result.push(this.prices[this.basic[row]]);
      }
      return result;
    }

    calculateEstimates() {
      const basicPrices = this.getBasicPrices();
      const estimates = [];

      for (let col = 0; col < this.prices.length; col += 1) {
        let sum = zero;
        for (let row = 0; row < this.matrix.length; row += 1) {
          sum = sum.plus(basicPrices[row].times(this.matrix[row][col]));
        }
        estimates.push(sum.minus(this.prices[col]));
      }
      return estimates;
    }

    calculateObjective() {
      const basicPrices = this.getBasicPrices();
      return dotProduct(basicPrices, this.right).plus(this.constant);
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
      if (!pivot.sign) {
        throw new Error('Нулевой разрешающий элемент.');
      }

      const colCount = this.matrix[pivotRow].length;
      const newPivotRow = [];
      for (let col = 0; col < colCount; col += 1) {
        newPivotRow.push(this.matrix[pivotRow][col].over(pivot));
      }
      const newPivotRight = this.right[pivotRow].over(pivot);

      for (let row = 0; row < this.matrix.length; row += 1) {
        if (row === pivotRow) continue;
        const factor = this.matrix[row][pivotCol];
        if (!factor.sign) continue;

        const updatedRow = [];
        for (let col = 0; col < colCount; col += 1) {
          updatedRow.push(this.matrix[row][col].minus(factor.times(newPivotRow[col])));
        }
        this.matrix[row] = updatedRow;
        this.right[row] = this.right[row].minus(factor.times(newPivotRight));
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
      for (let row = 0; row < this.basic.length; row += 1) {
        point[this.basic[row]] = this.right[row];
      }
      return point;
    }

    dropRow(rowIndex) {
      this.matrix.splice(rowIndex, 1);
      this.right.splice(rowIndex, 1);
      this.basic.splice(rowIndex, 1);
      this.originalRows.splice(rowIndex, 1);
    }

    // удаление искусственных столбцов перед переходом ко второй фазе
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
      for (let row = 0; row < this.matrix.length; row += 1) {
        const newRow = [];
        for (let i = 0; i < keptCols.length; i += 1) {
          newRow.push(this.matrix[row][keptCols[i]]);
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
      for (let row = 0; row < this.basic.length; row += 1) {
        newBasic.push(newIndexByOld.get(this.basic[row]));
      }
      this.basic = newBasic;

      const newNonbasic = [];
      for (let i = 0; i < this.nonbasic.length; i += 1) {
        const oldCol = this.nonbasic[i];
        if (newIndexByOld.has(oldCol)) {
          newNonbasic.push(newIndexByOld.get(oldCol));
        }
      }
      this.nonbasic = newNonbasic;
      this.artificial.clear();
    }
  }

  // построение таблицы с неотрицательными правыми частями и переменными W
  function buildInitialTableau(problem) {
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

    // если правая часть отрицательная умножаем строку на минус один
    for (let row = 0; row < rowCount; row += 1) {
      basic.push(-1);
      const signFactor = problem.bounds[row].sign < 0 ? one.negate() : one;
      rowSigns.push(signFactor);

      const scaledRow = [];
      for (let col = 0; col < originalVarCount; col += 1) {
        scaledRow.push(problem.constraints[row][col].times(signFactor));
      }
      matrix.push(scaledRow);
      right.push(problem.bounds[row].times(signFactor));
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

    // добавляем балансовые переменные для неравенств
    for (let row = 0; row < rowCount; row += 1) {
      let sign = problem.relations[row];
      if (rowSigns[row].sign < 0) {
        sign = FLIPPED_SIGN[sign];
      }
      if (sign === '=') continue;

      const coeff = sign === '<=' ? one : one.negate();
      const col = addColumn(`x${variableNames.length + 1}`, row, coeff);
      if (sign === '<=') {
        basic[row] = col;
      }
    }

    // для строк без базиса ищем единичный столбец либо добавляем искусственную W
    for (let row = 0; row < rowCount; row += 1) {
      if (basic[row] !== -1) continue;

      for (let col = 0; col < originalVarCount; col += 1) {
        const elem = matrix[row][col];
        if (elem.sign > 0 && isUnitColumn(matrix, row, col)) {
          for (let c = 0; c < matrix[row].length; c += 1) {
            matrix[row][c] = matrix[row][c].over(elem);
          }
          right[row] = right[row].over(elem);
          basic[row] = col;
          break;
        }
      }

      if (basic[row] === -1) {
        const col = addColumn(`W${artificial.size + 1}`, row, one);
        basic[row] = col;
        artificial.add(col);
      }
    }

    return new ArtificialTableau(
      matrix,
      right,
      prices,
      variableNames,
      basic,
      artificial,
      problem.constant ?? zero,
    );
  }

  function isUnitColumn(matrix, targetRow, col) {
    for (let row = 0; row < matrix.length; row += 1) {
      if (row !== targetRow && matrix[row][col].sign !== 0) {
        return false;
      }
    }
    return true;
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
