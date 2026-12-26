// ADR-0070 Amendment 3 — the rules on a `credential` that no reference facet states: it has one
// issuer, and its @maxAge is a duration. Ported rule-for-rule, WITH THE SAME MESSAGE TEXT, from
// the TS reference server/typescript/packages/metadata/src/loader/credential-validation.ts; the
// fixtures under fixtures/conformance/ (`error-credential-*`) are the contract.
//
//   C1 ERR_BAD_ATTR_VALUE   a credential sets both @issuerSystem and @issuerOrganization
//   C2 ERR_BAD_ATTR_VALUE   @maxAge is not an unsigned ISO 8601 duration (`P365D`, `P1Y`, `PT12H`)

using MetaObjects.Core.Reporting;
using MetaObjects.Core.Systems;
using MetaObjects.Meta;
using MetaObjects.Validation;

namespace MetaObjects.Loader;

public static partial class ValidationPasses
{
    private const string CredentialAttrIssuerSystem = "issuerSystem";
    private const string CredentialAttrIssuerOrganization = "issuerOrganization";
    private const string CredentialAttrMaxAge = "maxAge";

    public static IReadOnlyList<MetaError> ValidateCredentials(MetaData root)
    {
        var errors = new List<MetaError>();
        foreach (var system in root.Children())
        {
            if (system.Type != TYPE_SYSTEM) continue;
            foreach (var credential in system.Children())
            {
                if (credential.Type != TYPE_CREDENTIAL) continue;
                var label = $"credential.{credential.SubType} \"{system.Name}.{credential.Name}\"";
                if (credential.Attr(CredentialAttrIssuerSystem) is not null && credential.Attr(CredentialAttrIssuerOrganization) is not null)
                {
                    errors.Add(new MetaError(
                        $"{label} sets both @{CredentialAttrIssuerSystem} and @{CredentialAttrIssuerOrganization}; a credential has one issuer, so remove one.",
                        ErrorCode.ERR_BAD_ATTR_VALUE, Envelope: credential.Source));
                }
                var maxAge = credential.Attr(CredentialAttrMaxAge);
                if (maxAge is not null && !(maxAge is string age && age.StartsWith('P') && ReportingConstants.ISO_DURATION_RE.IsMatch(age)))
                {
                    errors.Add(new MetaError(
                        $"{label} attribute '@{CredentialAttrMaxAge}' has value '{maxAge}', which is not an ISO 8601 duration (for example P365D, P1Y or PT12H).",
                        ErrorCode.ERR_BAD_ATTR_VALUE, Envelope: credential.Source));
                }
            }
        }
        return errors;
    }

    /// <summary>
    /// ADR-0070 Amendment 9 — a <c>role.service</c> may list a <c>role.token</c> in <c>@holds</c>
    /// only when that token's <c>@heldBy</c> names the service role's system.
    /// </summary>
    public static IReadOnlyList<MetaError> ValidateTokenHolds(MetaData root)
    {
        var errors = new List<MetaError>();
        SymbolTable? table = null;
        var holdsFacet = new ReferenceFacet([TYPE_ROLE], TargetSubTypes: [SystemsConstants.ROLE_SUBTYPE_TOKEN]);
        var heldByFacet = new ReferenceFacet([TYPE_ORGANIZATION, TYPE_SYSTEM]);
        foreach (var system in root.Children())
        {
            if (system.Type != TYPE_SYSTEM) continue;
            foreach (var role in system.Children())
            {
                if (role.Type != TYPE_ROLE || role.SubType != SystemsConstants.ROLE_SUBTYPE_SERVICE) continue;
                List<string> refs = role.Attr(SystemsConstants.ROLE_ATTR_HOLDS) switch
                {
                    string one when one.Length > 0 => [one],
                    IEnumerable<string> many => many.Where(s => s.Length > 0).ToList(),
                    IEnumerable<object?> many => many.OfType<string>().Where(s => s.Length > 0).ToList(),
                    _ => [],
                };
                if (refs.Count == 0) continue;
                table ??= SymbolTable.Build(root);
                var roleDeclarer = NamingRefs.DeclaringNodeFor(role, SystemsConstants.ROLE_ATTR_HOLDS);
                var rolePkg = NamingRefs.EffectivePackageOf(NamingRefs.TopLevelNodeOf(roleDeclarer));
                foreach (var reference in refs)
                {
                    var found = table.Lookup(roleDeclarer, reference, holdsFacet, rolePkg);
                    if (found.Ambiguous is not null || found.Path is null || found.Path.Count == 0) continue;
                    var token = found.Path[^1];
                    if (token.Type != TYPE_ROLE || token.SubType != SystemsConstants.ROLE_SUBTYPE_TOKEN) continue;
                    var tokenAddress = $"{found.Path[0].ResolutionKey()}.{token.Name}";
                    MetaData? heldByNode = null;
                    if (token.Attr(SystemsConstants.ROLE_ATTR_HELD_BY) is string heldByRaw && heldByRaw.Length > 0)
                    {
                        var tokenDeclarer = NamingRefs.DeclaringNodeFor(token, SystemsConstants.ROLE_ATTR_HELD_BY);
                        var tokenPkg = NamingRefs.EffectivePackageOf(NamingRefs.TopLevelNodeOf(tokenDeclarer));
                        var heldFound = table.Lookup(tokenDeclarer, heldByRaw, heldByFacet, tokenPkg);
                        if (heldFound.Ambiguous is null && heldFound.Path is { Count: > 0 })
                        {
                            heldByNode = heldFound.Path[^1];
                        }
                    }
                    if (ReferenceEquals(heldByNode, system)) continue;
                    var message = heldByNode is null
                        ? $"role.service \"{system.Name}.{role.Name}\" @{SystemsConstants.ROLE_ATTR_HOLDS} \"{tokenAddress}\", which declares no @{SystemsConstants.ROLE_ATTR_HELD_BY}; a role may hold a token only when the token's @{SystemsConstants.ROLE_ATTR_HELD_BY} names its system \"{system.ResolutionKey()}\"."
                        : $"role.service \"{system.Name}.{role.Name}\" @{SystemsConstants.ROLE_ATTR_HOLDS} \"{tokenAddress}\", whose @{SystemsConstants.ROLE_ATTR_HELD_BY} is \"{heldByNode.ResolutionKey()}\" ({heldByNode.Type}.{heldByNode.SubType}), not system \"{system.ResolutionKey()}\"; the owner of the token decides which system may hold it.";
                    errors.Add(new MetaError(message, ErrorCode.ERR_TOKEN_NOT_HELD_BY_SYSTEM, Envelope: role.Source));
                }
            }
        }
        return errors;
    }
}
