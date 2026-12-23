/** Sources of the worked examples in docs/examples (#568), loaded only when one is chosen. */
import deliveryChoices from '../../docs/examples/delivery-choices.md?raw';
import phonePlans from '../../docs/examples/phone-plans.md?raw';
import quickQuiz from '../../docs/examples/quick-quiz.md?raw';
import tripBudget from '../../docs/examples/trip-budget.md?raw';

export const EXAMPLE_TEXTS = {
  'delivery-choices': deliveryChoices,
  'phone-plans': phonePlans,
  'quick-quiz': quickQuiz,
  'trip-budget': tripBudget,
} as const;
