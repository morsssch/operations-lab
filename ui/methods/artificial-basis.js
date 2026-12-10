// Метод искусственного базиса (Фаза I → вывод W → Фаза II)

function executeArtificialPhases(problem) {
  const grid = lpTableau.createGrid(problem, true);
  const originalPrices = grid.prices.slice();

  if (grid.artificial.size === 0) {
    const status = labSimplex.iterate(grid, 'Искусственные переменные не нужны. Начальная таблица');
    return { table: grid, status };
  }

  // Фаза I: максимизируем -∑W
  grid.prices = grid.prices.map((_, col) => (
    grid.artificial.has(col) ? labMath.one.negate() : labMath.zero
  ));

  const phaseOneStatus = labSimplex.iterate(
    grid,
    'Фаза I: f(x, w) → max',
    'Все Δ ≥ 0 и δ ≥ 0: фаза I завершена.',
  );
  if (phaseOneStatus !== 'optimal') {
    return { table: grid, status: 'limit' };
  }

  const phaseOneValue = grid.calculateObjective();
  if (phaseOneValue.sign !== 0) {
    grid.note('Фаза I завершена', `f(x, w) = ${phaseOneValue} < 0: допустимого плана нет.`);
    return { table: grid, status: 'infeasible' };
  }

  // Убираем нулевые искусственные переменные из базиса (или удаляем зависимую строку)
  let row = 0;
  while (row < grid.basic.length) {
    const basicCol = grid.basic[row];
    if (!grid.artificial.has(basicCol)) {
      row += 1;
      continue;
    }

    let enteringCol = -1;
    for (const col of grid.nonbasic) {
      if (!grid.artificial.has(col) && grid.matrix[row][col].sign !== 0) {
        if (enteringCol === -1 || col < enteringCol) enteringCol = col;
      }
    }

    if (enteringCol === -1) {
      const originalRowNumber = grid.originalRows[row] + 1;
      grid.note(
        `Удаляем зависимое ограничение №${originalRowNumber}`,
        'Строка нулевая по настоящим переменным.',
      );
      grid.dropRow(row);
      continue;
    }

    const leavingName = grid.variableNames[basicCol];
    const enteringName = grid.variableNames[enteringCol];
    grid.recalculateTableau(row, enteringCol);
    grid.record(
      `Убираем ${leavingName} из базиса`,
      `${leavingName} заменяется на ${enteringName}.`,
    );
    row += 1;
  }

  // Фаза II: удаляем столбцы W, возвращаем исходные цены и дорешиваем симплексом
  grid.switchToPhaseTwo(originalPrices);
  const phaseTwoStatus = labSimplex.iterate(
    grid,
    'Фаза II: таблица без W, Δ по исходной целевой функции',
  );
  return { table: grid, status: phaseTwoStatus };
}

function runArtificialBasisMethod(data) {
  const problem = labProblem.parseProblem(data);
  const mib = executeArtificialPhases(problem);
  const result = lpTableau.packResult(problem, mib.table, mib.status, ['МИБ (фаза I → фаза II)']);
  return labReports.linearResponse(problem, result);
}

globalThis.labArtificialBasis = { run: runArtificialBasisMethod, solve: executeArtificialPhases };
