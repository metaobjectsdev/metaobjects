#nullable enable
namespace MetaObjects.Render;

/// <summary>
/// The model name of a generated payload property whose JSON name is another (<c>@jsonName</c>). A
/// template names fields by their model names, so the renderer reads this before
/// <c>[JsonPropertyName]</c>.
/// </summary>
[System.AttributeUsage(System.AttributeTargets.Property, Inherited = true)]
public sealed class TemplateNameAttribute(string name) : System.Attribute
{
    public string Name { get; } = name;
}
