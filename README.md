# Исследование операций

Настольное офлайн-приложение для лабораторных работ по линейному программированию и транспортной задаче. Показывает пошаговый ход решения, формулы и таблицы с вычислениями в точных дробях.

## Возможности
- **Симплекс-метод** (`ui/methods/simplex.js`) — каноническая форма, оценки, ведущий элемент, пересчёт таблиц, проверка оптимальности.
- **Проверка на оптимальность** (`ui/methods/optimality.js`) — допустимость плана, двойственная задача, условия дополняющей нежёсткости.
- **Искусственный базис** (`ui/methods/artificial-basis.js`) — вспомогательная цель, вывод искусственных переменных и оптимизация исходной.
- **Прямая и двойственная задачи** (`ui/methods/primal-dual.js`) — двойственная постановка и получение двойственного плана.
- **Двойственный симплекс** (`ui/methods/dual-simplex.js`) — выбор ведущей строки и столбца, переход к допустимому базису.
- **Транспортная задача** (`ui/methods/transport.js`) — северо-западный угол / минимальная стоимость, потенциалы и цикл перераспределения.
- **Проверка устойчивости** (`ui/methods/stability.js`) — интервалы изменения коэффициентов цели и правых частей.
- Готовые примеры по кнопкам **1–3**, ввод дробей (`3/4`) и десятичных чисел, копирование и экспорт отчёта в TXT.

## Стек
- **Вычисления и интерфейс:** JavaScript (изолированные модули методов в `ui/methods/`), HTML/CSS
- **Обёртки:** нативное окно macOS (`native/`), Electron + NSIS для Windows (`windows/`)
- **Тесты:** Node.js (`node:test`)

## Запуск и сборка
Готовые сборки (не требуют Python или Node.js) доступны в [Releases](https://github.com/morsssch/operations-lab/releases/latest):
- **Windows 10/11 (x64):** `OperationsLab-Windows-x64.exe`
- **macOS 12+ (Apple Silicon / Intel):** распаковать `OperationsLab-macOS.zip` и открыть `Исследование операций.app`

Запуск тестов из исходников:

```sh
node --test tests/methods.test.cjs
```

Сборка под macOS (нужны Xcode Command Line Tools):

```sh
sh native/build.sh --universal
sh native/package.sh "Исследование операций.app"
```

Сборка под Windows с macOS/Linux (нужны `unzip`, `makensis` и [архив Electron Windows x64](https://github.com/electron/electron/releases/tag/v45.3.0)):

```sh
mkdir -p dist
sh windows/build.sh electron-v45.3.0-win32-x64.zip dist/OperationsLab-Windows-x64.exe
```

## Структура
| Путь | Назначение |
| --- | --- |
| `ui/` | Интерфейс и вычислительные модули методов (`ui/methods/`, `ui/methods/shared/`) |
| `native/` | Нативная оболочка и скрипты сборки под macOS |
| `windows/` | Оболочка Electron и упаковка установщика Windows |
| `tests/` | Автотесты расчётных методов (`methods.test.cjs`) |
