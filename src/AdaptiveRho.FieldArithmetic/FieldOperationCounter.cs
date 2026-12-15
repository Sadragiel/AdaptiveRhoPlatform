namespace AdaptiveRho.FieldArithmetic;

public readonly record struct FieldOperationCounts(
    long Multiplications,
    long Squares,
    long AdditionsOrSubtractions,
    long Inversions,
    long MemoryLoads);

/// <summary>Deterministic logical operation counts; not hardware counters.</summary>
public sealed class FieldOperationCounter
{
    public long Multiplications { get; private set; }
    public long Squares { get; private set; }
    public long AdditionsOrSubtractions { get; private set; }
    public long Inversions { get; private set; }
    public long MemoryLoads { get; private set; }

    public FieldOperationCounts Snapshot() => new(
        Multiplications, Squares, AdditionsOrSubtractions, Inversions, MemoryLoads);

    public void Reset() =>
        (Multiplications, Squares, AdditionsOrSubtractions, Inversions, MemoryLoads) = (0, 0, 0, 0, 0);

    public void RecordMultiplication(long count = 1) => Multiplications += count;
    public void RecordSquare(long count = 1) => Squares += count;
    public void RecordAdditionOrSubtraction(long count = 1) => AdditionsOrSubtractions += count;
    public void RecordInverse(long count = 1) => Inversions += count;
    public void RecordMemoryLoad(long count = 1) => MemoryLoads += count;
}

public static class CountedFieldOperations
{
    public static FieldElement Add(FieldElement left, FieldElement right, FieldOperationCounter? counter)
    {
        counter?.RecordAdditionOrSubtraction();
        return left + right;
    }

    public static FieldElement Subtract(FieldElement left, FieldElement right, FieldOperationCounter? counter)
    {
        counter?.RecordAdditionOrSubtraction();
        return left - right;
    }

    public static FieldElement Multiply(FieldElement left, FieldElement right, FieldOperationCounter? counter)
    {
        counter?.RecordMultiplication();
        return left * right;
    }

    public static FieldElement Square(FieldElement value, FieldOperationCounter? counter)
    {
        counter?.RecordSquare();
        return value.Square();
    }

    public static FieldElement Inverse(FieldElement value, FieldOperationCounter? counter)
    {
        counter?.RecordInverse();
        return value.Inverse();
    }
}
