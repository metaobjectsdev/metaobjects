// ADR-0070 Amendment 3 — the rules on a `credential` that no reference facet states: it has one
// issuer, and its @maxAge is a duration. Ported rule-for-rule, WITH THE SAME MESSAGE TEXT, from
// the TS reference server/typescript/packages/metadata/src/loader/credential-validation.ts; the
// fixtures under fixtures/conformance/ (`error-credential-*`) are the contract.
//
//   C1 ERR_BAD_ATTR_VALUE   a credential sets both @issuerSystem and @issuerOrganization
//   C2 ERR_BAD_ATTR_VALUE   @maxAge is not an unsigned ISO 8601 duration (`P365D`, `P1Y`, `PT12H`)

using MetaObjects.Core.Reporting;
using MetaObjects.Meta;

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
}
