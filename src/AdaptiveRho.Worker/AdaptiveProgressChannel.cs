using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AdaptiveRho.Parallel;

namespace AdaptiveRho.Worker;

/// <summary>One bounded frame outstanding. The host acknowledges ONLY after its
/// progress sink has accepted the exact bytes. Failure/deadline stops computation.</summary>
internal sealed class AdaptiveProgressChannel(string taskId)
{
    public async ValueTask Publish(BoundedPartitionProgress progress, CancellationToken cancellationToken)
    {
        var report = new AdaptiveWorkerObservation(taskId, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), progress);
        var json = JsonSerializer.Serialize(report);
        var bytes = Encoding.UTF8.GetBytes(json);
        if (bytes.Length > 8192) throw new InvalidDataException("Progress frame too large.");
        var hash = "sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
        await Console.Out.WriteLineAsync(("ADAPTIVE_PROGRESS " + json).AsMemory(), cancellationToken);
        await Console.Out.FlushAsync(cancellationToken);
        // Do not use ReadLine: unbounded input must not be allocated before validation.
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        var acknowledgement = new StringBuilder();
        var character = new char[1];
        while (acknowledgement.Length <= 80)
        {
            if (await Console.In.ReadAsync(character.AsMemory(), timeout.Token) == 0)
                throw new InvalidDataException("Progress host disconnected.");
            if (character[0] == '\n') break;
            acknowledgement.Append(character[0]);
        }
        if (acknowledgement.ToString() != "ACK " + hash)
            throw new InvalidDataException("Progress acknowledgement mismatch.");
    }
}
