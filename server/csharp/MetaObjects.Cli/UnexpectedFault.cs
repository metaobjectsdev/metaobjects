using MetaObjects.Config;

namespace MetaObjects.Cli;

/// <summary>
/// Top-level unexpected-fault guard for <c>dotnet meta</c>. Prints the agreed notice only
/// when the tool stops on an exception it did not expect — never on a mistake in the user's
/// model, a missing setting, a usage error, or a filesystem error.
/// </summary>
public static class UnexpectedFault
{
    public const string Notice =
        "This looks like a fault in MetaObjects, not in your model. Your agent can prepare a report for you to read. Nothing is sent without your yes.";

    public static bool IsExpectedUserError(Exception ex) =>
        ex is MetaModelException
            or MetadataLocationException
            or ShippedContextException
            or IOException
            or UnauthorizedAccessException;

    public static int Run(Func<int> action, TextWriter err)
    {
        try
        {
            return action();
        }
        catch (Exception ex) when (!IsExpectedUserError(ex))
        {
            err.WriteLine(ex);
            err.WriteLine(Notice);
            return 1;
        }
    }
}
