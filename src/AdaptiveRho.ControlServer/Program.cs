using System.Text.Json;
using System.Text.RegularExpressions;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
var configured = Environment.GetEnvironmentVariable("ADAPTIVE_RHO_ARTIFACT_ROOT") ??
                 Path.Combine(Directory.GetCurrentDirectory(), "artifacts", "local");
var artifactRoot = Path.GetFullPath(configured);
Directory.CreateDirectory(artifactRoot);

app.MapGet("/health", () => Results.Ok(new { status = "healthy", service = "adaptive-rho-control" }));
app.MapGet("/ready", () => Results.Ok(new { status = Directory.Exists(artifactRoot) ? "ready" : "not_ready" }));
app.MapGet("/api/experiments/{id}", (string id) =>
{
    var root = Resolve(id);
    var state = Path.Combine(root, "metadata", "state.json");
    return File.Exists(state) ? Results.File(state, "application/json") : Results.NotFound();
});
app.MapPost("/api/experiments/{id}/cancel", async (string id) =>
{
    var root = Resolve(id);
    var metadata = Path.Combine(root, "metadata");
    Directory.CreateDirectory(metadata);
    await File.WriteAllTextAsync(Path.Combine(metadata, "cancel.request"), "cancel requested\n");
    return Results.Accepted($"/api/experiments/{id}", new { experiment_id = id, cancellation_requested = true });
});

app.Run();
return;

string Resolve(string id)
{
    if (!Regex.IsMatch(id, "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$"))
        throw new BadHttpRequestException("Invalid experiment identifier.");
    var resolved = Path.GetFullPath(Path.Combine(artifactRoot, id));
    if (!resolved.StartsWith(artifactRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
        throw new BadHttpRequestException("Experiment path escaped artifact root.");
    return resolved;
}
