import { describe, it, expect } from 'vitest';
import { validateStructuredVariables } from './frontmatterPostProcessor';

describe('validateStructuredVariables', () => {
	describe('Valid variables', () => {
		it('should validate simple primitives', () => {
			const vars = new Map<string, unknown>([
				['string', 'test'],
				['number', 42],
				['boolean', true],
				['null', null],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
			expect(result.warnings).toHaveLength(0);
		});

		it('should validate arrays', () => {
			const vars = new Map<string, unknown>([
				['simpleArray', [1, 2, 3]],
				['stringArray', ['a', 'b', 'c']],
				['mixedArray', [1, 'two', true, null]],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it('should validate objects', () => {
			const vars = new Map<string, unknown>([
				['simpleObject', { name: 'test', age: 30 }],
				['nestedObject', { user: { name: 'test', active: true } }],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it('should validate date strings with @date: prefix', () => {
			const vars = new Map<string, unknown>([
				['dateString', '@date:2024-01-15T10:30:00.000Z'],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});
	});

	describe('Invalid types', () => {
		it('should reject functions', () => {
			const vars = new Map<string, unknown>([
				['func', () => {}],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]).toContain('func');
			expect(result.errors[0]).toContain('function');
		});

		it('should reject symbols', () => {
			const vars = new Map<string, unknown>([
				['sym', Symbol('test')],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]).toContain('sym');
			expect(result.errors[0]).toContain('symbol');
		});

		it('should warn about BigInt', () => {
			const vars = new Map<string, unknown>([
				['bigNum', BigInt(123)],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true); // Warning, not error
			expect(result.warnings).toHaveLength(1);
			expect(result.warnings[0]).toContain('bigNum');
			expect(result.warnings[0]).toContain('BigInt');
		});

		it('should reject functions nested in objects', () => {
			const vars = new Map<string, unknown>([
				['obj', { data: 'test', callback: () => {} }],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]).toContain('obj.callback');
			expect(result.errors[0]).toContain('function');
		});
	});

	describe('Circular references', () => {
		it('should allow shared references (same object in multiple places)', () => {
			// This is NOT a circular reference - just the same object referenced twice
			const shared = { value: 'shared data' };
			const obj = {
				branch1: shared,
				branch2: shared
			};

			const vars = new Map<string, unknown>([
				['obj', obj],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it('should allow deeply shared references', () => {
			const shared = { value: 'shared' };
			const obj = {
				level1: {
					a: shared,
					b: { nested: shared }
				},
				level2: {
					c: shared,
					d: [shared, shared]
				}
			};

			const vars = new Map<string, unknown>([
				['obj', obj],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it('should detect circular reference in object', () => {
			const circular: any = { name: 'test' };
			circular.self = circular;

			const vars = new Map<string, unknown>([
				['circular', circular],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]).toContain('circular');
			expect(result.errors[0]).toContain('circular reference');
		});

		it('should detect circular reference in nested object', () => {
			const obj1: any = { name: 'obj1' };
			const obj2: any = { name: 'obj2', parent: obj1 };
			obj1.child = obj2;

			const vars = new Map<string, unknown>([
				['nested', obj1],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors.length).toBeGreaterThan(0);
			expect(result.errors[0]).toContain('circular reference');
		});

		it('should detect circular reference in array', () => {
			const arr: any[] = [1, 2, 3];
			arr.push(arr);

			const vars = new Map<string, unknown>([
				['arrayCircular', arr],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]).toContain('circular reference');
		});
	});

	describe('Deep nesting', () => {
		const nest = (depth: number, wrap: (inner: unknown) => unknown, bottom: unknown) => {
			let value = bottom;
			for (let i = 0; i < depth; i++) value = wrap(value);
			return value;
		};

		it.each([
			['objects', (inner: unknown) => ({ nested: inner })],
			['arrays', (inner: unknown) => [inner]],
		])('accepts valid %s of any depth without overflowing the stack', (_name, wrap) => {
			const result = validateStructuredVariables(new Map([['deep', nest(50_000, wrap, 'bottom')]]));

			expect(result).toEqual({ isValid: true, warnings: [], errors: [] });
		});

		it('checks an object shared by many branches once', () => {
			const shared = nest(60, (inner) => ({ a: inner, b: inner }), 'bottom');
			expect(validateStructuredVariables(new Map([['dag', shared]])).isValid).toBe(true);
		});

		it('checks what follows a hole in a sparse array', () => {
			// eslint-disable-next-line no-sparse-arrays
			const result = validateStructuredVariables(new Map([['items', [, Symbol('bad')]]]));
			expect(result.errors).toEqual([expect.stringContaining('"items[1]" contains a symbol')]);
		});

		it('still finds a cycle and an unsupported value far down', () => {
			const loop: Record<string, unknown> = { run: () => {} };
			loop.self = loop;
			const result = validateStructuredVariables(
				new Map([['deep', nest(12, (inner) => ({ a: inner }), loop)]]),
			);

			expect(result.errors).toEqual([
				expect.stringMatching(/^Variable "deep(\.a){12}\.run" contains a function/),
				expect.stringMatching(/^Variable "deep(\.a){12}\.self" contains a circular reference/),
			]);
		});
	});

	describe('Multiple issues', () => {
		it('should report multiple errors from different variables', () => {
			const circular: any = { name: 'test' };
			circular.self = circular;

			const vars = new Map<string, unknown>([
				['circular', circular],
				['func', () => {}],
				['sym', Symbol('test')],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors.length).toBeGreaterThanOrEqual(3);
		});

		it('should report multiple issues in the same object', () => {
			const problematic = {
				callback: () => {},
				id: Symbol('id'),
				bigNumber: BigInt(999),
			};

			const vars = new Map<string, unknown>([
				['problematic', problematic],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(false);
			expect(result.errors.length).toBeGreaterThanOrEqual(2); // function and symbol
			expect(result.warnings).toHaveLength(1); // BigInt
		});
	});

	describe('Edge cases', () => {
		it('should handle empty Map', () => {
			const vars = new Map<string, unknown>();

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
			expect(result.warnings).toHaveLength(0);
		});

		it('should handle undefined and null values', () => {
			const vars = new Map<string, unknown>([
				['undef', undefined],
				['nullVal', null],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it('should handle Date objects', () => {
			const vars = new Map<string, unknown>([
				['date', new Date('2024-01-15')],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});

		it('should handle objects with Date properties', () => {
			const vars = new Map<string, unknown>([
				['event', { name: 'Meeting', date: new Date('2024-01-15'), attendees: ['Alice', 'Bob'] }],
			]);

			const result = validateStructuredVariables(vars);

			expect(result.isValid).toBe(true);
			expect(result.errors).toHaveLength(0);
		});
	});
});