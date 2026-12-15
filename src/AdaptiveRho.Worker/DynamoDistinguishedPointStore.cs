using System.Globalization;
using System.Numerics;
using System.Text.Json;
using AdaptiveRho.Curves;
using AdaptiveRho.Parallel;
using AdaptiveRho.Solvers;
using Amazon.DynamoDBv2;
using Amazon.DynamoDBv2.Model;

namespace AdaptiveRho.Worker;

// AWS-specific adapter remains outside the mathematical libraries.
internal sealed class DynamoDistinguishedPointStore : IDistinguishedPointStore
{
    private const string Table = "adaptive-rho-dev-distinguished-points";
    private readonly IAmazonDynamoDB _client;
    private readonly PrimeSubgroup _subgroup;
    private readonly WeierstrassPoint _target;
    private readonly DistinguishedPointScope _scope;
    private readonly string _storageScope;
    private int _stored;
    private BigInteger? _accepted;

    public DynamoDistinguishedPointStore(IAmazonDynamoDB client, PrimeSubgroup subgroup, WeierstrassPoint target,
        DistinguishedPointScope scope, string codeRevision, string runtimeHash, string? adaptiveCampaign = null)
    {
        _client = client; _subgroup = subgroup; _target = target; _scope = scope;
        _storageScope = DynamoStorageScope.Create(scope.Key, codeRevision, runtimeHash, adaptiveCampaign);
    }
    public int StoredPointCount => _stored; // Per-process inserts, not global table size.
    public BigInteger? AcceptedDiscreteLog => _accepted;
    private Dictionary<string, AttributeValue> Key(string point) => new()
    { ["scope"] = new() { S = _storageScope }, ["point"] = new() { S = point } };

    private void Validate(DistinguishedPointRecord record)
    {
        record.Validate();
        if (record.Scope != _scope) throw new InvalidDataException("Foreign distinguished-point scope.");
        var state = record.ToState(_subgroup.Curve);
        if (record.AlphaValue < 0 || record.AlphaValue >= _subgroup.Order.Value || record.BetaValue < 0 || record.BetaValue >= _subgroup.Order.Value
            || state.Point.X.Value.ToString(CultureInfo.InvariantCulture) != record.X
            || state.Point.Y.Value.ToString(CultureInfo.InvariantCulture) != record.Y
            || !DistinguishedPredicate.IsDistinguished(state.Point, record.DistinguishedBits)
            || !_subgroup.Curve.Add(_subgroup.Curve.Multiply(_subgroup.Generator, state.A),
                _subgroup.Curve.Multiply(_target, state.B)).Equals(state.Point))
            throw new InvalidDataException("Invalid distinguished-point equation.");
    }
    public async ValueTask<DistinguishedBatchResult> SubmitAsync(CompressedDistinguishedPointBatch batch, CancellationToken cancellationToken)
    {
        var records = DistinguishedPointBatchCodec.Decode(batch);
        foreach (var record in records) Validate(record);
        var results = new List<DistinguishedInsertResult>();
        foreach (var record in records)
        {
            var key = Key("POINT#" + record.PointKey);
            var item = new Dictionary<string, AttributeValue>(key) { ["record"] = new() { S = JsonSerializer.Serialize(record) } };
            try
            {
                await _client.PutItemAsync(new PutItemRequest { TableName = Table, Item = item,
                    ConditionExpression = "attribute_not_exists(#p)", ExpressionAttributeNames = new() { ["#p"] = "point" } }, cancellationToken).ConfigureAwait(false);
                _stored++;
                results.Add(new(record.RecordId, DistinguishedInsertKind.Accepted));
                continue;
            }
            catch (ConditionalCheckFailedException) { /* Another process already owns this point. */ }
            var existing = await _client.GetItemAsync(new GetItemRequest { TableName = Table, Key = key, ConsistentRead = true }, cancellationToken).ConfigureAwait(false);
            var previous = JsonSerializer.Deserialize<DistinguishedPointRecord>(existing.Item["record"].S)
                ?? throw new InvalidDataException("Stored DP record absent.");
            Validate(previous);
            if (previous.RecordId == record.RecordId) results.Add(new(record.RecordId, DistinguishedInsertKind.RetryDuplicateDelivery));
            else if (previous.WalkId == record.WalkId || previous.Alpha == record.Alpha && previous.Beta == record.Beta)
                results.Add(new(record.RecordId, DistinguishedInsertKind.DuplicateState, null, previous.RecordId));
            else if (CollisionResolver.TryResolve(_subgroup, _target, previous.ToState(_subgroup.Curve), record.ToState(_subgroup.Curve), out var recovered))
            {
                var solution = Key("SOLUTION"); solution["scalar"] = new() { S = recovered.ToString(CultureInfo.InvariantCulture) };
                try
                {
                    await _client.PutItemAsync(new PutItemRequest { TableName = Table, Item = solution,
                        ConditionExpression = "attribute_not_exists(#p)", ExpressionAttributeNames = new() { ["#p"] = "point" } }, cancellationToken).ConfigureAwait(false);
                }
                catch (ConditionalCheckFailedException) { }
                _accepted = recovered;
                if (previous.WalkId.StartsWith("walk-", StringComparison.Ordinal) && record.WalkId.StartsWith("walk-", StringComparison.Ordinal)
                    && int.TryParse(previous.WalkId.AsSpan(5), NumberStyles.None, CultureInfo.InvariantCulture, out var firstWalk)
                    && int.TryParse(record.WalkId.AsSpan(5), NumberStyles.None, CultureInfo.InvariantCulture, out var secondWalk)
                    && firstWalk % 2 != secondWalk % 2)
                {
                    var proof = Key("CROSS_PARTITION_PROOF");
                    proof["first_record"] = new() { S = JsonSerializer.Serialize(previous) };
                    proof["second_record"] = new() { S = JsonSerializer.Serialize(record) };
                    proof["scalar"] = new() { S = recovered.ToString(CultureInfo.InvariantCulture) };
                    try
                    {
                        await _client.PutItemAsync(new PutItemRequest { TableName = Table, Item = proof,
                            ConditionExpression = "attribute_not_exists(#p)", ExpressionAttributeNames = new() { ["#p"] = "point" } }, cancellationToken).ConfigureAwait(false);
                    }
                    catch (ConditionalCheckFailedException) { }
                }
                results.Add(new(record.RecordId, DistinguishedInsertKind.InformativeCollision, recovered, previous.RecordId));
            }
            else results.Add(new(record.RecordId, DistinguishedInsertKind.UninformativeCollision, null, previous.RecordId));
        }
        var storedSolution = await _client.GetItemAsync(new GetItemRequest { TableName = Table, Key = Key("SOLUTION"), ConsistentRead = true }, cancellationToken).ConfigureAwait(false);
        if (storedSolution.Item is { Count: > 0 })
        {
            var scalar = BigInteger.Parse(storedSolution.Item["scalar"].S, CultureInfo.InvariantCulture);
            if (scalar < 0 || scalar >= _subgroup.Order.Value || !_subgroup.Curve.Multiply(_subgroup.Generator, scalar).Equals(_target))
                throw new InvalidDataException("Stored solution is not mathematically valid.");
            _accepted = scalar;
        }
        return new(results);
    }
}
