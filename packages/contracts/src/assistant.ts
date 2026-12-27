import { z } from 'zod';

export const AnswerCandidateSchema = z.strictObject({
  question: z.string().trim().min(3).max(300),
  answer: z.string().trim().min(1).max(1000),
});

export const MenuChoiceSchema = z
  .strictObject({
    label: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^\r\n]+$/),
    keywords: z.string().trim().max(200),
    action: z.enum(['ANSWER', 'CALLBACK', 'OTHER']),
    reply: z.string().trim().max(1000),
  })
  .refine((choice) => choice.action !== 'ANSWER' || choice.reply.length > 0, {
    path: ['reply'],
    message: 'Enter an answer for this menu choice.',
  });

export const AssistantPreferencesSchema = z
  .strictObject({
    memoryEnabled: z.boolean().default(false),
    memoryMinutes: z.number().int().min(1).max(1440).default(30),
    memoryTurns: z.number().int().min(1).max(5).default(3),
    menuEnabled: z.boolean().default(false),
    welcome: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .default(
        'Hi! How can we help you today? Reply with a number or type your question.',
      ),
    choices: z
      .array(MenuChoiceSchema)
      .min(1)
      .max(8)
      .default([
        {
          label: 'Track an application',
          keywords:
            'tracking, track application, track my application, application tracking, how to track my application',
          action: 'ANSWER',
          reply:
            'Which service did you apply for? Please leave out personal ID numbers.',
        },
        {
          label: 'Request a callback',
          keywords: 'callback, call me, customer care',
          action: 'CALLBACK',
          reply: '',
        },
        {
          label: 'Something else',
          keywords: 'other, others',
          action: 'OTHER',
          reply: 'Please type your question so we can help.',
        },
      ]),
    cacheEnabled: z.boolean().default(false),
    threshold: z.number().min(0.65).max(1).default(0.84),
    expiryDays: z.number().int().min(1).max(365).default(30),
    answers: z
      .array(
        AnswerCandidateSchema.extend({
          approvedAt: z.number().int().nonnegative(),
          stale: z.boolean(),
        }),
      )
      .max(50)
      .default([]),
    costPerCall: z.number().min(0).max(100).default(0),
    currency: z.enum(['INR', 'USD', 'EUR', 'GBP']).default('INR'),
  })
  .superRefine((prefs, ctx) => {
    const unique = new Set<string>();
    for (const [index, entry] of prefs.answers.entries()) {
      const normalized = entry.question
        .normalize('NFKC')
        .toLowerCase()
        .replace(/\s+/g, ' ');
      if (unique.has(normalized))
        ctx.addIssue({
          code: 'custom',
          path: ['answers', index, 'question'],
          message: 'Use a different question for each approved answer.',
        });
      unique.add(normalized);
    }
  });

const count = z.number().int().nonnegative();
export const UsageSchema = z.strictObject({
  since: count,
  menu: count,
  cache: count,
  rule: count,
  ai: count,
});
export type AssistantPreferences = z.infer<typeof AssistantPreferencesSchema>;
export type AnswerCandidate = z.infer<typeof AnswerCandidateSchema>;
export type Usage = z.infer<typeof UsageSchema>;
export type MenuChoice = z.infer<typeof MenuChoiceSchema>;
